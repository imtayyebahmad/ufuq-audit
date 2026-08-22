import {
  AuditCancelledError,
  AuditFailedError,
  runAudit,
  type RunAuditResult,
} from '../../../../packages/engine/src/pipeline/run-audit.ts';
import type { AuditPersistence, AuditStatus } from '../../../../packages/engine/src/pipeline/persistence.ts';
import type { IssueTypeMeta } from '../../../../packages/engine/src/pipeline/to-issues.ts';
import { CancellationToken, type CancellationRegistry } from '../lib/cancellation.ts';
import type { JobContext } from '../queues/runtime.ts';
import { AuditStateMachine } from '../state-machine.ts';
import { JOB_NAMES, jobIdFor, type AuditRunPayload } from '../queues/topology.ts';
import type { QueueRuntime } from '../queues/runtime.ts';

/**
 * `audit.run` processor.
 *
 * Owns one audit from enqueue to published score, then hands enrichment off to
 * a separate queue and returns. It deliberately does not wait for enrichment:
 * the customer sees a usable score in seconds, and PSI/GSC refine it later.
 */

export interface AuditProcessorDeps {
  persistence: AuditPersistence;
  catalog: readonly (IssueTypeMeta & { thresholds?: Record<string, unknown> | null; isActive?: boolean })[];
  cancellation: CancellationRegistry;
  queue: QueueRuntime;
  /** Default wall-clock budget when the payload does not set one. */
  defaultTimeoutMs?: number;
  now?: () => number;
  /** Enrichment is opt-in; without providers the audit simply completes. */
  enrichmentEnabled?: boolean;
}

export interface AuditJobResult {
  auditId: string;
  status: AuditStatus;
  score: number | null;
  pagesCrawled: number;
  issues: number;
  enrichmentJobs: string[];
  cancelled: boolean;
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000;

export function createAuditProcessor(deps: AuditProcessorDeps) {
  return async function processAuditRun(ctx: JobContext<AuditRunPayload>): Promise<AuditJobResult> {
    const { payload } = ctx;
    const machine = new AuditStateMachine('QUEUED');

    // The token is created before the audit row exists, so cancellation
    // requested during queue wait is already visible on the first poll.
    const token = new CancellationToken({
      auditId: payload.auditId ?? jobIdFor(JOB_NAMES.AUDIT_RUN, payload.startUrl),
      registry: deps.cancellation,
      timeoutMs: payload.timeoutMs ?? deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS,
      now: deps.now,
    });

    let result: RunAuditResult | null = null;

    try {
      result = await runAudit({
        audit: {
          projectId: payload.projectId,
          domainId: payload.domainId,
          startUrl: payload.startUrl,
          trigger: payload.trigger ?? 'MANUAL',
        },
        crawl: {
          startUrl: payload.startUrl,
          ...payload.crawl,
          shouldStop: token.shouldStop,
        },
        persistence: deps.persistence,
        catalog: deps.catalog,
        onStatus: (status) => {
          // Transitions are recorded through the machine so an out-of-order
          // status from a retry cannot move a terminal audit.
          machine.apply(status);
          ctx.log(`status -> ${status}`);
          void ctx.updateProgress({ status });
        },
      });
    } catch (err) {
      if (err instanceof AuditCancelledError) {
        machine.apply('CANCELED');
        ctx.log(`cancelled: ${token.observedReason ?? 'USER_REQUESTED'}`);
        // Cancellation is an outcome, not a job failure. Throwing here would
        // burn a retry and re-crawl a site the user asked us to stop crawling.
        return {
          auditId: err.auditId,
          status: 'CANCELED',
          score: null,
          pagesCrawled: 0,
          issues: 0,
          enrichmentJobs: [],
          cancelled: true,
        };
      }

      if (err instanceof AuditFailedError) {
        machine.apply('FAILED');
        // A site that cannot be crawled will not become crawlable on retry
        // within the backoff window, and retrying re-hits their server.
        ctx.log(`unrecoverable: ${err.message}`);
        return {
          auditId: err.auditId,
          status: 'FAILED',
          score: null,
          pagesCrawled: 0,
          issues: 0,
          enrichmentJobs: [],
          cancelled: false,
        };
      }

      // Anything else is an infrastructure problem worth retrying.
      throw err;
    }

    machine.apply('COMPLETED');

    // ---- enrichment: fire and forget --------------------------------------
    //
    // RESCORE is deliberately NOT enqueued here. Enqueuing it alongside PSI
    // and GSC would let it run before either has finished — the `enrich`
    // queue's concurrency (2) and the `audit` queue's concurrency (4) are
    // independent, so a rescore job can and does get scheduled in the same
    // round as the jobs it is supposed to wait for. Each enrichment processor
    // enqueues RESCORE itself once IT settles (success, clean degrade, or
    // final failed attempt) instead — see enrich.processor.ts. Because
    // `calculateUfuqScore` is pure, a rescore that runs before both providers
    // have landed is not wrong, only premature: the next one to finish
    // enqueues a fresh rescore under the same deterministic job id and
    // supersedes it.
    const enrichmentJobs: string[] = [];
    if (deps.enrichmentEnabled) {
      const origin = result.summary.origin;
      for (const name of [JOB_NAMES.ENRICH_PSI, JOB_NAMES.ENRICH_GSC] as const) {
        enrichmentJobs.push(
          await deps.queue.add(
            name,
            { auditId: result.auditId, origin },
            { jobId: jobIdFor(name, result.auditId) },
          ),
        );
      }
      await deps.persistence.setAuditStatus(result.auditId, 'ENRICHING');
    }

    return {
      auditId: result.auditId,
      status: enrichmentJobs.length > 0 ? 'ENRICHING' : 'COMPLETED',
      score: result.score.score,
      pagesCrawled: result.summary.fetched,
      issues: result.issuesWritten,
      enrichmentJobs,
      cancelled: false,
    };
  };
}
