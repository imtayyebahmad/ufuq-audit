import { assertRegistryMatchesCatalog } from '../../../packages/engine/src/rules/registry.ts';
import type { AuditPersistence } from '../../../packages/engine/src/pipeline/persistence.ts';
import type { IssueTypeMeta } from '../../../packages/engine/src/pipeline/to-issues.ts';
import { createAuditProcessor, type AuditProcessorDeps } from './processors/audit.processor.ts';
import {
  createGscProcessor,
  createPsiProcessor,
  createRescoreProcessor,
  type EnrichDeps,
} from './processors/enrich.processor.ts';
import type { QueueRuntime } from './queues/runtime.ts';
import { JOB_NAMES } from './queues/topology.ts';
import type { CancellationRegistry } from './lib/cancellation.ts';

/**
 * Worker bootstrap.
 *
 * Registers every processor against a runtime and installs the drift guard.
 * Identical whether the runtime is BullMQ or the in-memory one, which is what
 * lets the tests exercise the real wiring rather than a parallel copy of it.
 */

export interface BootstrapOptions {
  runtime: QueueRuntime;
  persistence: AuditPersistence;
  catalog: readonly (IssueTypeMeta & { thresholds?: Record<string, unknown> | null; isActive?: boolean })[];
  cancellation: CancellationRegistry;
  enrichment?: Omit<EnrichDeps, 'persistence' | 'queue'> & { enabled?: boolean };
  isTerminal?: (auditId: string) => Promise<boolean>;
  defaultTimeoutMs?: number;
  now?: () => number;
}

export interface WorkerHandle {
  runtime: QueueRuntime;
  shutdown(timeoutMs?: number): Promise<void>;
}

export function bootstrapWorker(options: BootstrapOptions): WorkerHandle {
  // Boot-time guard. A seeded check with no rule scores as a silent pass and
  // inflates every audit this worker produces, so refuse to start at all
  // rather than accept work we would answer wrongly.
  assertRegistryMatchesCatalog(
    options.catalog.map((entry) => ({ key: entry.key, scope: entry.scope, isActive: entry.isActive })),
  );

  const { runtime } = options;

  const auditDeps: AuditProcessorDeps = {
    persistence: options.persistence,
    catalog: options.catalog,
    cancellation: options.cancellation,
    queue: runtime,
    defaultTimeoutMs: options.defaultTimeoutMs,
    now: options.now,
    enrichmentEnabled: options.enrichment?.enabled ?? false,
  };

  runtime.register(JOB_NAMES.AUDIT_RUN, createAuditProcessor(auditDeps));

  if (options.enrichment) {
    const enrichDeps: EnrichDeps = { ...options.enrichment, persistence: options.persistence, queue: runtime };
    runtime.register(JOB_NAMES.ENRICH_PSI, createPsiProcessor(enrichDeps));
    runtime.register(JOB_NAMES.ENRICH_GSC, createGscProcessor(enrichDeps));
    runtime.register(
      JOB_NAMES.RESCORE,
      createRescoreProcessor({
        ...enrichDeps,
        isTerminal: options.isTerminal ?? (async () => false),
      }),
    );
  }

  return {
    runtime,
    shutdown: (timeoutMs) => runtime.shutdown(timeoutMs),
  };
}

/**
 * Installs SIGTERM/SIGINT handlers for a clean drain.
 *
 * Container orchestrators send SIGTERM and then SIGKILL after a grace period.
 * Without this, a rolling deploy kills mid-crawl and leaves `CrawlUrl` rows
 * stranded IN_PROGRESS until the resume path reclaims them.
 */
export function installShutdownHandlers(handle: WorkerHandle, graceMs = 25_000): () => void {
  let shuttingDown = false;

  const onSignal = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[worker] ${signal} received — draining (max ${graceMs}ms)`);
    handle
      .shutdown(graceMs)
      .then(() => process.exit(0))
      .catch((err) => {
        console.error('[worker] shutdown failed', err);
        process.exit(1);
      });
  };

  const sigterm = () => onSignal('SIGTERM');
  const sigint = () => onSignal('SIGINT');
  process.on('SIGTERM', sigterm);
  process.on('SIGINT', sigint);

  return () => {
    process.off('SIGTERM', sigterm);
    process.off('SIGINT', sigint);
  };
}
