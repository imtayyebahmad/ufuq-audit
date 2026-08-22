import { calculateUfuqScore, toAuditScoreFields, type CheckOutcome, type PerformanceInput } from '../../../scoring/src/index.ts';
import { normalizeAndHash } from '../../../engine/src/crawler/normalize.ts';
import { auditPageId, gscAnalyticsId, performanceMetricId } from '../ids.ts';
import type { PrismaLike } from '../prisma-port.ts';

/**
 * Postgres implementation of the worker's `EnrichmentStore` port
 * (apps/worker/src/processors/enrich.processor.ts).
 *
 * `rescore` is the provisional -> final transition: the initial audit scores
 * with `performance: null` (PERFORMANCE is Not Applicable, its 15% weight
 * redistributed — see docs/SCORING.md §5), publishes immediately, and this
 * re-runs the exact same pure `calculateUfuqScore` once PSI data has landed.
 * That only works because `run-audit.ts` persists the original 80
 * `CheckOutcome[]` verdicts inside `Audit.scoreBreakdown.checks` — without
 * them a rescore would need to re-crawl or re-run every rule just to recover
 * a number PSI landing three seconds late should not have required.
 */

export interface PerformanceSampleInput {
  url: string;
  strategy: 'MOBILE' | 'DESKTOP';
  lighthouseScore: number | null;
  lab?: Record<string, number | null>;
  field?: Record<string, number | null>;
}

export interface SearchAnalyticsRowInput {
  page: string;
  clicks: number;
  impressions: number;
  position: number;
}

const PERFORMANCE_BATCH = 500;
const GSC_BATCH = 500;

export class PrismaEnrichmentStore {
  private readonly client: PrismaLike;
  private readonly now: () => Date;

  constructor(client: PrismaLike, options: { now?: () => Date } = {}) {
    this.client = client;
    this.now = options.now ?? (() => new Date());
  }

  async savePerformance(auditId: string, samples: PerformanceSampleInput[]): Promise<number> {
    if (samples.length === 0) return 0;

    const withHash = samples
      .map((sample) => ({ sample, normalized: normalizeAndHash(sample.url) }))
      .filter(
        (entry): entry is { sample: PerformanceSampleInput; normalized: { url: string; hash: string } } =>
          entry.normalized !== null,
      );
    if (withHash.length === 0) return 0;

    // Link to the AuditPage this sample belongs to when one exists. It will
    // not for the (rare) case of a URL PSI was pointed at that the crawl
    // itself never reached — `pageId` is nullable in schema for exactly this.
    const existingPages = (await this.client.auditPage.findMany({
      where: { auditId, urlHash: { in: withHash.map((e) => e.normalized.hash) } },
      select: { urlHash: true },
    })) as Array<{ urlHash: string }>;
    const pageHashes = new Set(existingPages.map((p) => p.urlHash));

    let written = 0;
    for (let i = 0; i < withHash.length; i += PERFORMANCE_BATCH) {
      const batch = withHash.slice(i, i + PERFORMANCE_BATCH);
      const result = await this.client.performanceMetrics.createMany({
        data: batch.map(({ sample, normalized }) => ({
          id: performanceMetricId(auditId, normalized.hash, sample.strategy, 'LAB_PSI'),
          auditId,
          pageId: pageHashes.has(normalized.hash) ? auditPageId(auditId, normalized.hash) : null,
          url: normalized.url,
          urlHash: normalized.hash,
          strategy: sample.strategy,
          source: 'LAB_PSI',
          performanceScore: sample.lighthouseScore,
          lcpMs: sample.lab?.['lcpMs'] ?? null,
          fcpMs: sample.lab?.['fcpMs'] ?? null,
          clsScore: sample.lab?.['clsScore'] ?? null,
          tbtMs: sample.lab?.['tbtMs'] ?? null,
          siMs: sample.lab?.['siMs'] ?? null,
          ttiMs: sample.lab?.['ttiMs'] ?? null,
          ttfbMs: sample.lab?.['ttfbMs'] ?? null,
          fieldLcpMs: sample.field?.['lcpMs'] ?? null,
          fieldInpMs: sample.field?.['inpMs'] ?? null,
          fieldCls: sample.field?.['cls'] ?? null,
          fieldFcpMs: sample.field?.['fcpMs'] ?? null,
          fieldTtfbMs: sample.field?.['ttfbMs'] ?? null,
          fetchedAt: this.now(),
        })),
        skipDuplicates: true,
      });
      written += result.count;
    }

    return written;
  }

  async saveSearchAnalytics(auditId: string, rows: SearchAnalyticsRowInput[]): Promise<number> {
    if (rows.length === 0) return 0;

    const audit = (await this.client.audit.findUnique({ where: { id: auditId } })) as { projectId?: string } | null;
    if (!audit?.projectId) return 0;

    const integrations = (await this.client.gscIntegration.findMany({
      where: { projectId: audit.projectId },
    })) as Array<{ id: string }>;
    const integration = integrations[0];
    // No connected property: there is nowhere to attach these rows. Expected
    // for the majority of audits — GSC is opt-in — so this is a silent 0, not
    // an error, matching the "no provider" degrade path in enrich.processor.ts.
    if (!integration) return 0;

    const now = this.now();
    // Bucketed to the day the enrichment ran, not the GSC reporting window —
    // this is a point-in-time snapshot for the audit, not a historical series.
    const dateKey = now.toISOString().slice(0, 10);

    let written = 0;
    for (let i = 0; i < rows.length; i += GSC_BATCH) {
      const batch = rows.slice(i, i + GSC_BATCH);
      const result = await this.client.gscAnalytics.createMany({
        data: batch.map((row) => {
          const pageHash = normalizeAndHash(row.page)?.hash ?? deriveFallbackHash(row.page);
          return {
            id: gscAnalyticsId(integration.id, dateKey, pageHash),
            gscIntegrationId: integration.id,
            projectId: audit.projectId,
            date: new Date(dateKey),
            page: row.page,
            pageHash,
            // Empty-string sentinels, not null: Postgres treats NULL as
            // distinct in a unique index, so two page-level (no query/
            // country/device breakdown) rows for the same page on the same
            // day would NOT collide on the unique constraint if these were
            // null, and every rescore-triggered re-save would duplicate the
            // row.
            query: '',
            country: '',
            device: '',
            clicks: row.clicks,
            impressions: row.impressions,
            ctr: row.impressions > 0 ? row.clicks / row.impressions : 0,
            position: row.position,
          };
        }),
        skipDuplicates: true,
      });
      written += result.count;
    }

    await this.client.gscIntegration
      .update({ where: { id: integration.id }, data: { lastSyncedAt: now, lastSyncError: null } })
      .catch(() => undefined);

    return written;
  }

  async rescore(auditId: string): Promise<{ score: number; performanceApplicable: boolean }> {
    const audit = (await this.client.audit.findUnique({ where: { id: auditId } })) as Record<string, unknown> | null;
    if (!audit) throw new Error(`Cannot rescore: audit ${auditId} does not exist`);

    const breakdown = audit['scoreBreakdown'] as { checks?: CheckOutcome[] } | null | undefined;
    const checks = breakdown?.checks;
    if (!checks || checks.length === 0) {
      throw new Error(
        `Cannot rescore audit ${auditId}: no CheckOutcome[] in scoreBreakdown. ` +
          `This audit predates the M8 rescore support, or finalizeAudit was called without it.`,
      );
    }

    const performance = await this.loadPerformanceInput(auditId);
    const pagesCrawled = typeof audit['pagesCrawled'] === 'number' ? (audit['pagesCrawled'] as number) : undefined;

    const rescored = calculateUfuqScore({ checks, performance, pagesCrawled });
    const scoreFields = toAuditScoreFields(rescored);

    await this.client.audit.update({
      where: { id: auditId },
      data: {
        ...scoreFields,
        scoreBreakdown: { ...(scoreFields.scoreBreakdown as Record<string, unknown>), checks },
      },
    });

    return { score: rescored.score, performanceApplicable: rescored.categories.PERFORMANCE.applicable };
  }

  /**
   * Best available performance sample for this audit, shaped for
   * `calculateUfuqScore`. Scoring takes one `PerformanceInput` for the whole
   * site, not per-page, so preference order is: the entry-point page's
   * mobile sample (mobile is the CWV field-data baseline Google leads with),
   * then any mobile sample, then whatever exists.
   */
  private async loadPerformanceInput(auditId: string): Promise<PerformanceInput | null> {
    const rows = (await this.client.performanceMetrics.findMany({
      where: { auditId },
    })) as Array<Record<string, unknown>>;
    if (rows.length === 0) return null;

    const pages = (await this.client.auditPage.findMany({
      where: { auditId, depth: 0 },
      select: { urlHash: true },
    })) as Array<{ urlHash: string }>;
    const entryHash = pages[0]?.urlHash;

    const best =
      rows.find((r) => r['strategy'] === 'MOBILE' && r['urlHash'] === entryHash) ??
      rows.find((r) => r['strategy'] === 'MOBILE') ??
      rows[0]!;

    return {
      lighthouseScore: (best['performanceScore'] as number | null) ?? null,
      lab: {
        lcpMs: (best['lcpMs'] as number | null) ?? null,
        fcpMs: (best['fcpMs'] as number | null) ?? null,
        clsScore: (best['clsScore'] as number | null) ?? null,
        tbtMs: (best['tbtMs'] as number | null) ?? null,
        siMs: (best['siMs'] as number | null) ?? null,
        ttfbMs: (best['ttfbMs'] as number | null) ?? null,
      },
      field: {
        lcpMs: (best['fieldLcpMs'] as number | null) ?? null,
        inpMs: (best['fieldInpMs'] as number | null) ?? null,
        cls: (best['fieldCls'] as number | null) ?? null,
        ttfbMs: (best['fieldTtfbMs'] as number | null) ?? null,
      },
    };
  }
}

function deriveFallbackHash(value: string): string {
  // normalizeAndHash rejects non-crawlable strings (e.g. a GSC "page" value
  // with an unusual scheme); fall back to hashing a synthetic URL so the row
  // is still written rather than silently dropped.
  return normalizeAndHash(`https://fallback.invalid/${encodeURIComponent(value)}`)?.hash ?? '0'.repeat(64);
}
