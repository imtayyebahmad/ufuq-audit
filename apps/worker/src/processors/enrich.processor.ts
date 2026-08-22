import { isNonRetryable } from '../../../../packages/integrations/src/errors.ts';
import type { AuditPersistence } from '../../../../packages/engine/src/pipeline/persistence.ts';
import { wrapNonRetryable, type JobContext, type QueueRuntime } from '../queues/runtime.ts';
import { JOB_NAMES, jobIdFor, type EnrichPayload, type RescorePayload } from '../queues/topology.ts';

/**
 * Enrichment processors.
 *
 * Strictly post-crawl and strictly optional. Every failure path here degrades
 * the audit rather than failing it: a PSI 429 or a revoked GSC token must never
 * cost a customer their score. The scoring engine already handles the degraded
 * case — a PERFORMANCE category with no data is Not Applicable and its 15% is
 * redistributed, so an upstream outage costs nothing.
 */

export interface PerformanceSample {
  url: string;
  strategy: 'MOBILE' | 'DESKTOP';
  lighthouseScore: number | null;
  lab?: Record<string, number | null>;
  field?: Record<string, number | null>;
}

/** Injected in Phase 4. Absent means the category stays Not Applicable. */
export interface PerformanceProvider {
  fetch(origin: string, urls: string[]): Promise<PerformanceSample[]>;
}

export interface SearchAnalyticsRow {
  page: string;
  clicks: number;
  impressions: number;
  position: number;
}

export interface SearchAnalyticsProvider {
  fetch(origin: string): Promise<SearchAnalyticsRow[]>;
}

export interface EnrichmentStore {
  savePerformance(auditId: string, samples: PerformanceSample[]): Promise<number>;
  saveSearchAnalytics(auditId: string, rows: SearchAnalyticsRow[]): Promise<number>;
  /** Recompute the score with whatever enrichment landed. */
  rescore(auditId: string): Promise<{ score: number; performanceApplicable: boolean }>;
}

export interface EnrichDeps {
  persistence: AuditPersistence;
  store: EnrichmentStore;
  performance?: PerformanceProvider;
  searchAnalytics?: SearchAnalyticsProvider;
  /**
   * Used to enqueue `audit.rescore` once this provider settles. Required
   * rather than optional: a provider with no way to trigger the rescore would
   * leave the audit stuck in ENRICHING forever on the very first success.
   */
  queue: QueueRuntime;
  /** Marks the audit COMPLETED even when providers are unavailable. */
  onSettled?: (auditId: string, outcome: 'ENRICHED' | 'DEGRADED') => Promise<void>;
}

export interface EnrichResult {
  auditId: string;
  provider: 'PSI' | 'GSC';
  samplesWritten: number;
  degraded: boolean;
  reason: string | null;
}

/**
 * Enqueue the rescore job for this audit.
 *
 * Deliberately not enqueued by `audit.processor.ts` alongside PSI/GSC — the
 * `enrich` and `audit` queues have independent concurrency, so a rescore
 * enqueued upfront can and does run before either provider has landed data.
 * Instead each provider enqueues it once IT personally settles (success,
 * clean degrade, or exhausted retries). Because `calculateUfuqScore` is pure,
 * a rescore that runs before the second provider finishes is not wrong, only
 * premature — the second provider's own call to this function enqueues a
 * fresh run under the same deterministic job id and supersedes it.
 *
 * Known gap: this dedup-by-jobId race is proven correct against
 * `InMemoryQueueRuntime` (see test/m8.verify.ts), where a job id becomes
 * reusable only once the prior run has left the waiting/active/delayed
 * states. The real BullMQ adapter is unverified — depending on version and
 * `removeOnComplete` settings, re-adding a completed job's id may need
 * different handling. Flagged in bullmq-runtime.ts's own header alongside its
 * other untested edges.
 */
async function triggerRescore(queue: QueueRuntime, auditId: string): Promise<void> {
  await queue.add(
    JOB_NAMES.RESCORE,
    { auditId, waitedFor: [] },
    { jobId: jobIdFor(JOB_NAMES.RESCORE, auditId) },
  );
}

export function createPsiProcessor(deps: EnrichDeps) {
  return async function processEnrichPsi(ctx: JobContext<EnrichPayload>): Promise<EnrichResult> {
    const { auditId, origin, urls } = ctx.payload;

    if (!deps.performance) {
      ctx.log('no performance provider configured — PERFORMANCE stays Not Applicable');
      await triggerRescore(deps.queue, auditId);
      return { auditId, provider: 'PSI', samplesWritten: 0, degraded: true, reason: 'NO_PROVIDER' };
    }

    try {
      const samples = await deps.performance.fetch(origin, urls ?? [origin]);
      const written = await deps.store.savePerformance(auditId, samples);
      ctx.log(`persisted ${written} performance samples`);
      await triggerRescore(deps.queue, auditId);
      return { auditId, provider: 'PSI', samplesWritten: written, degraded: false, reason: null };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      ctx.log(`PSI attempt ${ctx.attempt}/${ctx.maxAttempts} failed: ${reason}`);
      const permanent = isNonRetryable(err);
      const lastAttempt = ctx.attempt >= ctx.maxAttempts;
      if (permanent || lastAttempt) {
        // Nothing more is coming for this provider — settle the audit now
        // rather than leaving it in ENRICHING with no further trigger.
        await triggerRescore(deps.queue, auditId);
      }
      // A missing key or a rejected key (AuthError) is permanent: attempt 2
      // cannot succeed where attempt 1 failed for a reason that has not
      // changed, so it is promoted to NonRetryableError and the job fails on
      // this attempt instead of exhausting the queue's 5-attempt backoff.
      // Anything else (429, 5xx, network) is genuinely transient and rethrown
      // plain, so BullMQ retries with backoff — that pacing is the queue's
      // job, not this processor's (see @ufuq/integrations/src/errors.ts).
      wrapNonRetryable(err, isNonRetryable);
    }
  };
}

export function createGscProcessor(deps: EnrichDeps) {
  return async function processEnrichGsc(ctx: JobContext<EnrichPayload>): Promise<EnrichResult> {
    const { auditId, origin } = ctx.payload;

    if (!deps.searchAnalytics) {
      ctx.log('no Search Console integration — issue ordering stays crawl-only');
      await triggerRescore(deps.queue, auditId);
      return { auditId, provider: 'GSC', samplesWritten: 0, degraded: true, reason: 'NO_PROVIDER' };
    }

    try {
      const rows = await deps.searchAnalytics.fetch(origin);
      const written = await deps.store.saveSearchAnalytics(auditId, rows);
      ctx.log(`persisted ${written} search analytics rows`);
      await triggerRescore(deps.queue, auditId);
      return { auditId, provider: 'GSC', samplesWritten: written, degraded: false, reason: null };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      ctx.log(`GSC attempt ${ctx.attempt}/${ctx.maxAttempts} failed: ${reason}`);
      const permanent = isNonRetryable(err);
      const lastAttempt = ctx.attempt >= ctx.maxAttempts;
      if (permanent || lastAttempt) {
        await triggerRescore(deps.queue, auditId);
      }
      // See the PSI processor: permanent auth/config failures fail fast;
      // transient ones (429, 5xx) go through the queue's own backoff.
      wrapNonRetryable(err, isNonRetryable);
    }
  };
}

export interface RescoreResult {
  auditId: string;
  score: number;
  performanceApplicable: boolean;
  skipped: boolean;
}

/**
 * `audit.rescore` — recomputes the score once enrichment has settled.
 *
 * Safe to run repeatedly: `calculateUfuqScore` is a pure function, so
 * re-running it on the same inputs is idempotent. Skips terminal audits, which
 * is how a rescore arriving after a cancellation is discarded rather than
 * resurrecting the audit.
 */
export function createRescoreProcessor(deps: EnrichDeps & { isTerminal(auditId: string): Promise<boolean> }) {
  return async function processRescore(ctx: JobContext<RescorePayload>): Promise<RescoreResult> {
    const { auditId } = ctx.payload;

    if (await deps.isTerminal(auditId)) {
      ctx.log('audit already reached a terminal state — discarding rescore');
      return { auditId, score: 0, performanceApplicable: false, skipped: true };
    }

    const { score, performanceApplicable } = await deps.store.rescore(auditId);
    await deps.persistence.setAuditStatus(auditId, 'COMPLETED', { completedAt: new Date() });
    await deps.onSettled?.(auditId, performanceApplicable ? 'ENRICHED' : 'DEGRADED');
    ctx.log(`rescored to ${score} (performance ${performanceApplicable ? 'included' : 'N/A'})`);
    return { auditId, score, performanceApplicable, skipped: false };
  };
}
