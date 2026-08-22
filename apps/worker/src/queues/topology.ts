/**
 * Queue topology — the single source of truth for every queue, job name,
 * payload shape, and retry policy.
 *
 * Separate queues rather than priorities on one queue, because each has a
 * different concurrency ceiling and, more importantly, a different *meaning
 * when it fails*. An `audit` failure fails the customer's audit; an `enrich`
 * failure must not. Encoding that in the topology rather than in each handler
 * is what stops a future processor from quietly making enrichment fatal.
 */

export const QUEUE_NAMES = ['audit', 'enrich', 'ai', 'report'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

export const JOB_NAMES = {
  AUDIT_RUN: 'audit.run',
  ENRICH_PSI: 'enrich.psi',
  ENRICH_GSC: 'enrich.gsc',
  RESCORE: 'audit.rescore',
  AI_FIX: 'ai.fix',
  REPORT_PDF: 'report.pdf',
} as const;

export type JobName = (typeof JOB_NAMES)[keyof typeof JOB_NAMES];

// ---------------------------------------------------------------------------
//  Payloads
// ---------------------------------------------------------------------------

export interface AuditRunPayload {
  auditId?: string;
  projectId: string;
  domainId: string;
  startUrl: string;
  organizationId?: string;
  trigger?: 'MANUAL' | 'SCHEDULED' | 'WIDGET' | 'API' | 'WEBHOOK';
  crawl?: {
    maxPages?: number;
    maxDepth?: number;
    concurrency?: number;
    minDelayMs?: number;
    respectRobots?: boolean;
    useSitemap?: boolean;
    userAgent?: string;
    includePatterns?: string[];
    excludePatterns?: string[];
  };
  /** Wall-clock budget. The audit cancels itself when this elapses. */
  timeoutMs?: number;
}

export interface EnrichPayload {
  auditId: string;
  origin: string;
  /** Which URLs to enrich; empty means "the audit decides". */
  urls?: string[];
}

export interface RescorePayload {
  auditId: string;
  /** Enrichment jobs whose completion this rescore is waiting on. */
  waitedFor: string[];
}

export interface JobPayloads {
  [JOB_NAMES.AUDIT_RUN]: AuditRunPayload;
  [JOB_NAMES.ENRICH_PSI]: EnrichPayload;
  [JOB_NAMES.ENRICH_GSC]: EnrichPayload;
  [JOB_NAMES.RESCORE]: RescorePayload;
  [JOB_NAMES.AI_FIX]: { auditId: string; issueKey: string };
  [JOB_NAMES.REPORT_PDF]: { auditId: string; reportId: string };
}

// ---------------------------------------------------------------------------
//  Policy
// ---------------------------------------------------------------------------

export interface QueuePolicy {
  /** Jobs processed in parallel per worker process. */
  concurrency: number;
  attempts: number;
  backoffMs: number;
  /** Jobs per `rateLimitWindowMs`, for provider quotas. Null = unlimited. */
  rateLimit: { max: number; windowMs: number } | null;
  /**
   * Whether a terminal failure in this queue fails the audit.
   *
   * `false` is the load-bearing value: enrichment and AI are optional
   * refinements, and a PSI 429 must never cost a customer their audit.
   */
  failsAudit: boolean;
  /** Jobs kept after completion, for the dashboard's activity view. */
  keepCompleted: number;
  keepFailed: number;
}

export const QUEUE_POLICIES: Record<QueueName, QueuePolicy> = {
  audit: {
    concurrency: 4,
    attempts: 2,
    backoffMs: 5_000,
    rateLimit: null,
    failsAudit: true,
    keepCompleted: 100,
    keepFailed: 500,
  },
  enrich: {
    // PageSpeed Insights allows ~240 requests/minute per key and Search Console
    // has its own per-property quota; going wider just earns 429s.
    concurrency: 2,
    attempts: 5,
    backoffMs: 2_000,
    rateLimit: { max: 60, windowMs: 60_000 },
    failsAudit: false,
    keepCompleted: 50,
    keepFailed: 200,
  },
  ai: {
    concurrency: 4,
    attempts: 3,
    backoffMs: 3_000,
    rateLimit: { max: 100, windowMs: 60_000 },
    failsAudit: false,
    keepCompleted: 50,
    keepFailed: 200,
  },
  report: {
    concurrency: 2,
    attempts: 2,
    backoffMs: 5_000,
    rateLimit: null,
    failsAudit: false,
    keepCompleted: 50,
    keepFailed: 200,
  },
};

/** Which queue owns each job name. */
export const JOB_QUEUE: Record<JobName, QueueName> = {
  [JOB_NAMES.AUDIT_RUN]: 'audit',
  [JOB_NAMES.RESCORE]: 'audit',
  [JOB_NAMES.ENRICH_PSI]: 'enrich',
  [JOB_NAMES.ENRICH_GSC]: 'enrich',
  [JOB_NAMES.AI_FIX]: 'ai',
  [JOB_NAMES.REPORT_PDF]: 'report',
};

/**
 * Deterministic job id, so the same audit enqueued twice is one job.
 *
 * BullMQ deduplicates on job id while the job is active or waiting, which turns
 * a double-click on "Run audit" into a single crawl instead of two crawlers
 * hammering the same origin.
 */
export function jobIdFor(name: JobName, key: string): string {
  return `${name}:${key}`;
}
