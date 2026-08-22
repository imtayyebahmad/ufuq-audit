import { JOB_QUEUE, QUEUE_POLICIES, type JobName, type QueueName } from './topology.ts';

/**
 * Queue runtime port.
 *
 * The processors are written against this, not against BullMQ, so the entire
 * job lifecycle — retries, backoff, concurrency, failure handling — is
 * exercisable without Redis. The BullMQ adapter is a thin translation layer;
 * everything worth testing lives above it.
 */

export interface JobContext<T = unknown> {
  id: string;
  name: JobName;
  payload: T;
  /** 1-based. A first run is attempt 1. */
  attempt: number;
  maxAttempts: number;
  updateProgress(progress: number | Record<string, unknown>): Promise<void>;
  log(message: string): void;
}

export type JobHandler<T = unknown> = (ctx: JobContext<T>) => Promise<unknown>;

/**
 * Thrown by a processor to signal that retrying is pointless — a missing API
 * key, a revoked OAuth token, a malformed request. The runtime fails the job
 * on the current attempt instead of exhausting the queue's retry policy,
 * which otherwise burns `attempts - 1` doomed calls (and their backoff delay)
 * against a condition that will not change between them.
 *
 * `@ufuq/integrations` throws its own `AuthError`/`RequestError` classes
 * rather than this one directly, so the integrations package stays free of a
 * dependency on the worker. `wrapNonRetryable` bridges the two at the
 * processor boundary — see enrich.processor.ts.
 */
export class NonRetryableError extends Error {
  readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'NonRetryableError';
    this.cause = cause;
  }
}

/** Rethrows `err` as `NonRetryableError` when `predicate` says it is permanent. */
export function wrapNonRetryable(err: unknown, predicate: (err: unknown) => boolean): never {
  if (predicate(err)) {
    throw new NonRetryableError(err instanceof Error ? err.message : String(err), err);
  }
  throw err;
}

export interface AddJobOptions {
  /** Deduplication key while the job is waiting or active. */
  jobId?: string;
  delayMs?: number;
  attempts?: number;
  priority?: number;
}

export interface QueueRuntime {
  add<T>(name: JobName, payload: T, options?: AddJobOptions): Promise<string>;
  register<T>(name: JobName, handler: JobHandler<T>): void;
  /** Stop accepting work and wait for in-flight jobs. */
  shutdown(timeoutMs?: number): Promise<void>;
  readonly isShuttingDown: boolean;
}

export type JobState = 'waiting' | 'active' | 'completed' | 'failed' | 'delayed';

export interface JobRecord {
  id: string;
  name: JobName;
  queue: QueueName;
  payload: unknown;
  state: JobState;
  attempts: number;
  error: string | null;
  progress: Array<number | Record<string, unknown>>;
  logs: string[];
  enqueuedAt: number;
  finishedAt: number | null;
}

export interface InMemoryRuntimeOptions {
  /** Injected so retry backoff does not actually sleep in tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onEvent?: (event: { type: string; job: JobRecord }) => void;
}

/**
 * Deterministic in-memory runtime.
 *
 * Honours the same per-queue concurrency, attempt counts, and backoff as the
 * BullMQ adapter, and runs jobs to completion synchronously via `drain()` so
 * tests never race the scheduler.
 */
export class InMemoryQueueRuntime implements QueueRuntime {
  private readonly handlers = new Map<JobName, JobHandler<never>>();
  private readonly jobs = new Map<string, JobRecord>();
  private readonly waiting: string[] = [];
  private readonly active = new Map<QueueName, number>();
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly onEvent: (event: { type: string; job: JobRecord }) => void;
  private sequence = 0;
  private shuttingDown = false;

  constructor(options: InMemoryRuntimeOptions = {}) {
    this.sleep = options.sleep ?? (async () => undefined);
    this.now = options.now ?? Date.now;
    this.onEvent = options.onEvent ?? (() => undefined);
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  register<T>(name: JobName, handler: JobHandler<T>): void {
    this.handlers.set(name, handler as JobHandler<never>);
  }

  async add<T>(name: JobName, payload: T, options: AddJobOptions = {}): Promise<string> {
    if (this.shuttingDown) throw new Error('Runtime is shutting down; refusing new jobs');

    const id = options.jobId ?? `${name}:${++this.sequence}`;
    const existing = this.jobs.get(id);
    // BullMQ deduplicates on job id while waiting or active — a double-clicked
    // "Run audit" is one crawl, not two.
    if (existing && (existing.state === 'waiting' || existing.state === 'active' || existing.state === 'delayed')) {
      return id;
    }

    const queue = JOB_QUEUE[name];
    const record: JobRecord = {
      id,
      name,
      queue,
      payload,
      state: options.delayMs ? 'delayed' : 'waiting',
      attempts: 0,
      error: null,
      progress: [],
      logs: [],
      enqueuedAt: this.now(),
      finishedAt: null,
    };
    this.jobs.set(id, record);
    this.waiting.push(id);
    this.onEvent({ type: 'added', job: record });
    return id;
  }

  /** Run every queued job to completion, including jobs they enqueue. */
  async drain(maxRounds = 1000): Promise<void> {
    let rounds = 0;
    while (this.waiting.length > 0) {
      if (++rounds > maxRounds) throw new Error('drain() exceeded maxRounds — a job is enqueueing itself');

      const batch: string[] = [];
      const taken = new Map<QueueName, number>();

      for (let i = 0; i < this.waiting.length && batch.length < 64; ) {
        const id = this.waiting[i]!;
        const job = this.jobs.get(id)!;
        const limit = QUEUE_POLICIES[job.queue].concurrency;
        const inFlight = (this.active.get(job.queue) ?? 0) + (taken.get(job.queue) ?? 0);
        if (inFlight >= limit) {
          i++;
          continue;
        }
        taken.set(job.queue, (taken.get(job.queue) ?? 0) + 1);
        batch.push(id);
        this.waiting.splice(i, 1);
      }

      if (batch.length === 0) break;
      await Promise.all(batch.map((id) => this.run(id)));
    }
  }

  private async run(id: string): Promise<void> {
    const job = this.jobs.get(id)!;
    const handler = this.handlers.get(job.name);
    const policy = QUEUE_POLICIES[job.queue];

    if (!handler) {
      job.state = 'failed';
      job.error = `No handler registered for ${job.name}`;
      job.finishedAt = this.now();
      this.onEvent({ type: 'failed', job });
      return;
    }

    this.active.set(job.queue, (this.active.get(job.queue) ?? 0) + 1);
    job.state = 'active';
    this.onEvent({ type: 'active', job });

    try {
      for (let attempt = 1; attempt <= policy.attempts; attempt++) {
        job.attempts = attempt;
        try {
          await handler({
            id: job.id,
            name: job.name,
            payload: job.payload as never,
            attempt,
            maxAttempts: policy.attempts,
            updateProgress: async (progress) => {
              job.progress.push(progress);
            },
            log: (message) => job.logs.push(message),
          });
          job.state = 'completed';
          job.error = null;
          job.finishedAt = this.now();
          this.onEvent({ type: 'completed', job });
          return;
        } catch (err) {
          job.error = err instanceof Error ? err.message : String(err);
          const permanent = err instanceof NonRetryableError;
          if (permanent || attempt >= policy.attempts) {
            job.state = 'failed';
            job.finishedAt = this.now();
            this.onEvent({ type: permanent ? 'failed:nonretryable' : 'failed', job });
            return;
          }
          // Exponential backoff, matching the BullMQ adapter's setting.
          await this.sleep(policy.backoffMs * 2 ** (attempt - 1));
        }
      }
    } finally {
      this.active.set(job.queue, Math.max(0, (this.active.get(job.queue) ?? 1) - 1));
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    await this.drain();
  }

  // ---- inspection, for tests -------------------------------------------
  job(id: string): JobRecord | undefined {
    return this.jobs.get(id);
  }
  all(): JobRecord[] {
    return [...this.jobs.values()];
  }
  byName(name: JobName): JobRecord[] {
    return this.all().filter((job) => job.name === name);
  }
  counts(): Record<JobState, number> {
    const counts: Record<JobState, number> = { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 };
    for (const job of this.jobs.values()) counts[job.state]++;
    return counts;
  }
}
