import type { CrawlStore } from '../../../engine/src/crawler/store.ts';
import type { ExtractedPage } from '../../../engine/src/extractors/page.ts';
import type {
  AuditCounts,
  AuditPersistence,
  AuditScoreFields,
  AuditStatus,
  CrawlJobStats,
  CreateAuditInput,
  CreatedAudit,
} from '../../../engine/src/pipeline/persistence.ts';
import type { AuditIssueRecord } from '../../../engine/src/pipeline/to-issues.ts';
import { auditIssueId, auditIssuePageId, auditPageId, crawlUrlId, deterministicId } from '../ids.ts';
import type { PrismaLike } from '../prisma-port.ts';
import { PrismaCrawlStore } from '../stores/prisma-crawl-store.ts';

/**
 * Postgres implementation of the engine's persistence port.
 *
 * ### Batch sizing
 *
 * Postgres binds at most 65535 parameters per statement, so the safe batch size
 * is `65535 / columns`. `AuditPage` has ~60 columns, which caps it near 1000;
 * 500 leaves headroom and keeps individual statements short enough that a
 * failure retries cheaply. `AuditIssuePage` has 4 columns, so it batches far
 * larger. Getting this wrong does not fail in testing — it fails on the first
 * customer with 2,000 pages.
 */

const PAGE_BATCH = 500;
const ISSUE_BATCH = 200;
const ISSUE_PAGE_BATCH = 2000;

export interface PrismaAuditPersistenceOptions {
  /** Resolves `IssueType.key` -> `IssueType.id`. Cached for the audit. */
  issueTypeIds?: ReadonlyMap<string, string>;
  now?: () => Date;
}

export class PrismaAuditPersistence implements AuditPersistence {
  private readonly client: PrismaLike;
  private readonly now: () => Date;
  private issueTypeIds: Map<string, string> | null;

  constructor(client: PrismaLike, options: PrismaAuditPersistenceOptions = {}) {
    this.client = client;
    this.now = options.now ?? (() => new Date());
    this.issueTypeIds = options.issueTypeIds ? new Map(options.issueTypeIds) : null;
  }

  async createAudit(input: CreateAuditInput): Promise<CreatedAudit> {
    const audit = (await this.client.audit.create({
      data: {
        projectId: input.projectId,
        domainId: input.domainId,
        startUrl: input.startUrl,
        status: 'QUEUED',
        trigger: input.trigger ?? 'MANUAL',
        depthProfile: input.depthProfile ?? 'STANDARD',
        config: input.config ?? undefined,
        engineVersion: input.engineVersion ?? null,
        queuedAt: this.now(),
      },
    })) as { id: string };

    const crawlJob = (await this.client.crawlJob.create({
      data: { auditId: audit.id, status: 'QUEUED' },
    })) as { id: string };

    return { auditId: audit.id, crawlJobId: crawlJob.id };
  }

  crawlStore(crawlJobId: string): CrawlStore {
    return new PrismaCrawlStore(this.client, crawlJobId);
  }

  async setAuditStatus(auditId: string, status: AuditStatus, patch: Record<string, unknown> = {}): Promise<void> {
    await this.client.audit.update({ where: { id: auditId }, data: { status, ...patch } });
  }

  async saveCrawlJob(crawlJobId: string, stats: CrawlJobStats): Promise<void> {
    const { bytesFetched, ...rest } = stats;
    await this.client.crawlJob.update({
      where: { id: crawlJobId },
      data: {
        ...rest,
        // BigInt column: Prisma rejects a plain number here.
        ...(bytesFetched === undefined ? {} : { bytesFetched: BigInt(Math.max(0, Math.trunc(bytesFetched))) }),
      },
    });
  }

  async savePages(auditId: string, crawlJobId: string, pages: readonly ExtractedPage[]): Promise<number> {
    let written = 0;

    for (let i = 0; i < pages.length; i += PAGE_BATCH) {
      const batch = pages.slice(i, i + PAGE_BATCH);
      const result = await this.client.auditPage.createMany({
        data: batch.map((page) => {
          const r = page.record;
          return {
            id: auditPageId(auditId, r.urlHash),
            auditId,
            crawlUrlId: crawlUrlId(crawlJobId, r.urlHash),
            url: r.url,
            urlHash: r.urlHash,
            path: r.path,
            httpStatus: r.httpStatus,
            statusChain: r.statusChain,
            contentType: r.contentType,
            renderMode: r.renderMode,
            depth: r.depth,
            responseTimeMs: r.responseTimeMs,
            htmlSizeBytes: r.htmlSizeBytes,
            canonicalUrl: r.canonicalUrl,
            isSelfCanonical: r.isSelfCanonical,
            isIndexable: r.isIndexable,
            indexabilityReason: r.indexabilityReason,
            metaRobots: r.metaRobots,
            xRobotsTag: r.xRobotsTag,
            title: r.title,
            titleLength: r.titleLength,
            metaDescription: r.metaDescription,
            metaDescriptionLength: r.metaDescriptionLength,
            h1s: r.h1s,
            h2s: r.h2s,
            headingOutline: r.headingOutline,
            wordCount: r.wordCount,
            textToHtmlRatio: r.textToHtmlRatio,
            readabilityScore: r.readabilityScore,
            langAttr: r.langAttr,
            hreflang: r.hreflang,
            contentHash: r.contentHash,
            ogTags: r.ogTags,
            twitterTags: r.twitterTags,
            schemaTypes: r.schemaTypes,
            schemaJson: r.schemaJson,
            schemaValid: r.schemaValid,
            schemaErrors: r.schemaErrors,
            imagesTotal: r.imagesTotal,
            imagesMissingAlt: r.imagesMissingAlt,
            imagesOversized: r.imagesOversized,
            internalLinksOut: r.internalLinksOut,
            externalLinksOut: r.externalLinksOut,
            internalLinksIn: r.internalLinksIn,
            brokenLinksOut: r.brokenLinksOut,
            nofollowLinksOut: r.nofollowLinksOut,
            isOrphan: r.isOrphan,
            questionHeadings: r.questionHeadings,
            hasFaqSection: r.hasFaqSection,
            hasFaqSchema: r.hasFaqSchema,
            definitionBlocks: r.definitionBlocks,
            listBlocks: r.listBlocks,
            tableBlocks: r.tableBlocks,
            answerReadyBlocks: r.answerReadyBlocks,
            citationPassages: r.citationPassages,
            statisticsCount: r.statisticsCount,
            hasAuthorByline: r.hasAuthorByline,
            publishedAt: r.publishedAt,
            modifiedAt: r.modifiedAt,
            pageScore: r.pageScore,
            aeoScore: r.aeoScore,
            geoScore: r.geoScore,
            htmlSnapshotKey: r.htmlSnapshotKey,
            screenshotKey: r.screenshotKey,
          };
        }),
        // Idempotent: re-running after a crash collides on the derived id and
        // no-ops rather than duplicating the page.
        skipDuplicates: true,
      });
      written += result.count;
    }

    return written;
  }

  async saveIssues(auditId: string, issues: readonly AuditIssueRecord[]): Promise<number> {
    if (issues.length === 0) return 0;

    const issueTypeIds = await this.loadIssueTypeIds();
    const now = this.now();

    // An issue whose IssueType is not seeded cannot be written — the FK would
    // reject it. The registry drift guard exists to make this unreachable, so
    // reaching it is a bug worth failing loudly for rather than dropping rows.
    const unknown = issues.filter((issue) => !issueTypeIds.has(issue.issueTypeKey));
    if (unknown.length > 0) {
      throw new Error(
        `Cannot persist ${unknown.length} issue(s) with no seeded IssueType: ${unknown.map((i) => i.issueTypeKey).join(', ')}. Run the seed, or check registry drift.`,
      );
    }

    let written = 0;
    for (let i = 0; i < issues.length; i += ISSUE_BATCH) {
      const batch = issues.slice(i, i + ISSUE_BATCH);
      const result = await this.client.auditIssue.createMany({
        data: batch.map((issue) => ({
          id: auditIssueId(auditId, issue.issueTypeKey),
          auditId,
          issueTypeId: issueTypeIds.get(issue.issueTypeKey)!,
          issueTypeKey: issue.issueTypeKey,
          category: issue.category,
          scoreCategory: issue.scoreCategory,
          severity: issue.severity,
          status: 'OPEN',
          title: issue.title,
          description: issue.description,
          impact: issue.impact,
          howToFix: issue.howToFix,
          applicableUrlCount: issue.applicableUrlCount,
          affectedUrlCount: issue.affectedUrlCount,
          sampleUrls: issue.sampleUrls,
          evidence: issue.evidence ?? undefined,
          weight: issue.weight,
          failureIntensity: issue.failureIntensity ?? 0,
          pointsRecoverable: issue.pointsRecoverable ?? 0,
          priorityRank: issue.priorityRank ?? null,
          aiFixStatus: 'NOT_REQUESTED',
          firstDetectedAt: now,
        })),
        skipDuplicates: true,
      });
      written += result.count;
    }

    await this.saveIssuePages(auditId, issues);
    return written;
  }

  private async saveIssuePages(auditId: string, issues: readonly AuditIssueRecord[]): Promise<void> {
    const rows: Array<Record<string, unknown>> = [];

    // `AuditIssuePage.pageId` is a foreign key to `AuditPage`, and AuditPage
    // rows exist only for URLs that returned HTML. Findings on a 404, a
    // redirect, or a robots-blocked URL are real and stay on the issue itself
    // (affectedUrlCount, sampleUrls) — but they have no page row to join to,
    // and emitting one would violate the FK on the first write.
    const persistedPages = new Set(
      ((await this.client.auditPage.findMany({
        where: { auditId },
        select: { urlHash: true },
      })) as Array<{ urlHash: string }>).map((row) => row.urlHash),
    );

    for (const issue of issues) {
      const issueId = auditIssueId(auditId, issue.issueTypeKey);
      for (const page of issue.pages) {
        // Site-scope findings have no owning AuditPage row; their evidence
        // lives on the issue itself.
        if (page.urlHash === 'site') continue;
        if (!persistedPages.has(page.urlHash)) continue;
        const pageId = auditPageId(auditId, page.urlHash);
        rows.push({
          id: auditIssuePageId(issueId, pageId),
          issueId,
          pageId,
          evidence: page.evidence ?? undefined,
        });
      }
    }

    for (let i = 0; i < rows.length; i += ISSUE_PAGE_BATCH) {
      await this.client.auditIssuePage.createMany({
        data: rows.slice(i, i + ISSUE_PAGE_BATCH),
        skipDuplicates: true,
      });
    }
  }

  async finalizeAudit(auditId: string, fields: AuditScoreFields, counts: AuditCounts): Promise<void> {
    await this.client.audit.update({
      where: { id: auditId },
      data: {
        ...fields,
        scoreBreakdown: fields.scoreBreakdown ?? undefined,
        ...counts,
        status: 'COMPLETED',
        completedAt: this.now(),
      },
    });
  }

  private async loadIssueTypeIds(): Promise<Map<string, string>> {
    if (this.issueTypeIds !== null) return this.issueTypeIds;
    const rows = (await this.client.issueType.findMany({
      select: { id: true, key: true },
    })) as Array<{ id: string; key: string }>;
    this.issueTypeIds = new Map(rows.map((row) => [row.key, row.id]));
    return this.issueTypeIds;
  }
}

export { deterministicId };
