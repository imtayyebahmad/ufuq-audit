import { calculateUfuqScore, toAuditScoreFields } from '../../../scoring/src/index.ts';
import { Crawler, type CrawlConfig, type CrawlSummary } from '../crawler/crawl.ts';
import { assertRegistryMatchesCatalog, type CatalogEntry } from '../rules/registry.ts';
import { buildSiteContext, probeSite } from './context.ts';
import type { AuditPersistence, AuditStatus, CreateAuditInput } from './persistence.ts';
import { runRules, type RuleEngineResult } from './rule-engine.ts';
import { toAuditIssues, toCheckOutcomes, type IssueTypeMeta } from './to-issues.ts';
import type { SiteContext } from '../rules/types.ts';

/**
 * The audit pipeline, end to end.
 *
 *   crawl -> extract -> rules -> score -> persist
 *
 * Every dependency is injected, so this same function drives a real audit
 * against Postgres and an in-memory one in tests. It performs no I/O itself
 * beyond what the crawler and probes do.
 */

export const ENGINE_VERSION = '0.1.0';

/** The audit stopped because someone asked it to, or its deadline elapsed. */
export class AuditCancelledError extends Error {
  readonly auditId: string;
  constructor(auditId: string, reason: string) {
    super(`Audit ${auditId} cancelled: ${reason}`);
    this.name = 'AuditCancelledError';
    this.auditId = auditId;
  }
}

/** The audit could not produce a result. Distinct from "the site scored badly". */
export class AuditFailedError extends Error {
  readonly auditId: string;
  constructor(auditId: string, reason: string) {
    super(`Audit ${auditId} failed: ${reason}`);
    this.name = 'AuditFailedError';
    this.auditId = auditId;
  }
}

export interface RunAuditInput {
  audit: CreateAuditInput;
  crawl: Omit<CrawlConfig, 'startUrl'> & { startUrl?: string };
  persistence: AuditPersistence;
  /** Seeded IssueType rows. Also drives the boot-time drift guard. */
  catalog: readonly (IssueTypeMeta & Partial<CatalogEntry> & { thresholds?: Record<string, unknown> | null })[];
  /** Skip the registry drift assertion. Only for tests that inject partial rule sets. */
  skipDriftGuard?: boolean;
  now?: Date;
  onStatus?: (status: AuditStatus) => void;
}

export interface RunAuditResult {
  auditId: string;
  crawlJobId: string;
  summary: CrawlSummary;
  site: SiteContext;
  engine: RuleEngineResult;
  score: ReturnType<typeof calculateUfuqScore>;
  pagesWritten: number;
  issuesWritten: number;
  durationMs: number;
}

export async function runAudit(input: RunAuditInput): Promise<RunAuditResult> {
  const startedAt = Date.now();
  const now = input.now ?? new Date();

  // Boot guard: a seeded check with no rule would score as a silent pass and
  // inflate the customer's number. Fail before touching their server.
  if (!input.skipDriftGuard) {
    assertRegistryMatchesCatalog(
      input.catalog.map((entry) => ({ key: entry.key, scope: entry.scope, isActive: entry.isActive })),
    );
  }

  const { persistence } = input;
  const startUrl = input.crawl.startUrl ?? input.audit.startUrl;

  const { auditId, crawlJobId } = await persistence.createAudit({
    ...input.audit,
    startUrl,
    engineVersion: input.audit.engineVersion ?? ENGINE_VERSION,
  });

  const setStatus = async (status: AuditStatus, patch?: Record<string, unknown>) => {
    await persistence.setAuditStatus(auditId, status, patch);
    input.onStatus?.(status);
  };

  const store = persistence.crawlStore(crawlJobId);

  try {
    // ---- crawl ----------------------------------------------------------
    await setStatus('CRAWLING', { startedAt: now });
    await persistence.saveCrawlJob(crawlJobId, { status: 'RUNNING', startedAt: now });

    const crawler = new Crawler({ ...input.crawl, startUrl }, store);
    const summary = await crawler.run();

    await persistence.saveCrawlJob(crawlJobId, {
      status: summary.stoppedReason === 'CANCELLED' ? 'CANCELED' : 'COMPLETED',
      urlsQueued: summary.discovered,
      urlsFetched: summary.fetched,
      urlsFailed: summary.errors,
      urlsSkipped: summary.skipped + summary.blocked,
      bytesFetched: summary.bytesFetched,
      robotsTxtUrl: new URL('/robots.txt', summary.origin).toString(),
      robotsTxtStatus: summary.robotsStatus,
      sitemapUrls: summary.sitemapUrls,
      sitemapUrlCount: summary.sitemapUrlCount,
      completedAt: new Date(),
    });

    // A cancelled crawl must not be scored on partial data — a half-crawled
    // site would produce a real-looking number from an incomplete sample.
    if (summary.stoppedReason === 'CANCELLED') {
      await setStatus('CANCELED', { completedAt: new Date() });
      await persistence.saveCrawlJob(crawlJobId, { status: 'CANCELED', completedAt: new Date() });
      throw new AuditCancelledError(auditId, 'stopped before the crawl completed');
    }

    // A crawl that fetched nothing is not a zero-scoring site; it is a failed
    // audit. Publishing 0/100 would be a confident lie about a customer's site.
    if (summary.fetched === 0) {
      const reason =
        summary.robotsPolicy === 'DISALLOW_ALL'
          ? 'robots.txt disallowed the crawler entirely'
          : 'no pages could be fetched from the start URL';
      await setStatus('FAILED', { errorMessage: reason, completedAt: new Date() });
      throw new AuditFailedError(auditId, reason);
    }

    // ---- extract + rules -------------------------------------------------
    await setStatus('ANALYZING');
    const probes = await probeSite(summary.origin, { userAgent: input.crawl.userAgent });
    const site = await buildSiteContext({ crawler, store, summary, probes, catalog: input.catalog, now });
    const engineResult = runRules(site, { catalog: input.catalog.map((e) => ({ key: e.key, scope: e.scope, isActive: e.isActive })) });

    const pagesWritten = await persistence.savePages(auditId, crawlJobId, site.pages);

    // ---- score ------------------------------------------------------------
    await setStatus('SCORING');
    const outcomes = toCheckOutcomes(engineResult, input.catalog);
    const score = calculateUfuqScore({
      // The two CheckOutcome shapes are structurally identical; the cast keeps
      // @ufuq/engine from taking a build-time dependency on @ufuq/scoring types.
      checks: outcomes as unknown as Parameters<typeof calculateUfuqScore>[0]['checks'],
      performance: null,
      pagesCrawled: site.pages.length,
    });

    const issues = toAuditIssues(engineResult, input.catalog);
    // Carry the scoring engine's exact figures onto each issue so the action
    // plan in the UI reads the same numbers the headline score was built from.
    const byKey = new Map(score.priorityActions.map((action) => [action.key, action]));
    const contributions = new Map(
      Object.values(score.categories).flatMap((category) => category.contributions.map((c) => [c.key, c])),
    );
    const enriched = issues.map((issue) => ({
      ...issue,
      failureIntensity: contributions.get(issue.issueTypeKey)?.failureIntensity ?? 0,
      pointsRecoverable: byKey.get(issue.issueTypeKey)?.pointsRecoverable ?? 0,
      priorityRank: byKey.get(issue.issueTypeKey)?.rank ?? null,
    }));

    const issuesWritten = await persistence.saveIssues(auditId, enriched);

    // ---- finalize ---------------------------------------------------------
    const durationMs = Date.now() - startedAt;
    const scoreFields = toAuditScoreFields(score);
    await persistence.finalizeAudit(
      auditId,
      {
        ...scoreFields,
        // The raw CheckOutcome[] rides along inside the same JSON blob as the
        // rest of the breakdown. Nothing else persists the 80 pass/fail
        // verdicts on their own — AuditIssue rows exist only for FAILING
        // checks, so they cannot reconstruct the denominator a rescore needs.
        // Storing this is what lets `PrismaEnrichmentStore.rescore` call the
        // exact same `calculateUfuqScore` again with fresh performance data,
        // rather than re-crawling or re-running all 80 rules to get a score
        // that PSI landing a few seconds later should not have required.
        scoreBreakdown: {
          ...(scoreFields.scoreBreakdown as Record<string, unknown>),
          checks: outcomes,
        },
      } as never,
      {
        pagesDiscovered: summary.discovered,
        pagesCrawled: summary.fetched,
        pagesIndexable: site.pages.filter((p) => p.record.isIndexable).length,
        durationMs,
      },
    );

    return {
      auditId,
      crawlJobId,
      summary,
      site,
      engine: engineResult,
      score,
      pagesWritten,
      issuesWritten,
      durationMs,
    };
  } catch (err) {
    // Audits that already reached a terminal state carry their own reason;
    // only unexpected failures need the generic wrapper.
    const alreadyTerminal = err instanceof AuditCancelledError || err instanceof AuditFailedError;
    if (!alreadyTerminal) {
      const message = err instanceof Error ? err.message : String(err);
      await persistence
        .setAuditStatus(auditId, 'FAILED', { errorMessage: message, completedAt: new Date() })
        .catch(() => undefined);
    }
    throw err;
  }
}
