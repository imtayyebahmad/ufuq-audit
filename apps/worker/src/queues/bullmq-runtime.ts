import {
  JOB_QUEUE,
  QUEUE_NAMES,
  QUEUE_POLICIES,
  type JobName,
  type QueueName,
} from './topology.ts';
import { NonRetryableError, type AddJobOptions, type JobContext, type JobHandler, type QueueRuntime } from './runtime.ts';

/**
 * BullMQ adapter.
 *
 * A translation layer and nothing more — every decision worth testing (retry
 * counts, concurrency, rate limits, what a failure means) lives in
 * `topology.ts` and is exercised through `InMemoryQueueRuntime`. That keeps the
 * untestable-without-Redis surface as small as possible.
 *
 * NOTE: this file has never been executed in this repository — there is no
 * Redis here. It is written against the BullMQ 5 API and needs a live Redis to
 * be verified.
 */

/** Minimal structural types, so this module imports nothing at type-check time. */
interface BullQueue {
  add(name: string, data: unknown, opts?: Record<string, unknown>): Promise<{ id?: string }>;
  close(): Promise<void>;
}
interface BullJob {
  id?: string;
  name: string;
  data: unknown;
  attemptsMade: number;
  updateProgress(progress: number | object): Promise<void>;
  log(message: string): Promise<unknown>;
}
interface BullWorker {
  close(force?: boolean): Promise<void>;
  on(event: string, listener: (...args: never[]) => void): unknown;
}

export interface BullMqFactories {
  createQueue(name: QueueName, connection: unknown): BullQueue;
  createWorker(
    name: QueueName,
    processor: (job: BullJob) => Promise<unknown>,
    options: Record<string, unknown>,
    connection: unknown,
  ): BullWorker;
  /**
   * Optional bridge to BullMQ's own `UnrecoverableError`. Throwing an instance
   * of that specific class (not just any Error) is what tells BullMQ to skip
   * remaining attempts — our own `NonRetryableError` means nothing to it.
   * Without this hook a NonRetryableError still exhausts the full retry
   * policy on the real adapter; only the in-memory runtime (what the test
   * suite actually exercises) gets the fast-fail behaviour today.
   */
  createUnrecoverableError?(message: string): Error;
}

export interface BullMqRuntimeOptions {
  connection: unknown;
  factories: BullMqFactories;
  /** Only start workers for these queues. Omit to run all of them. */
  queues?: readonly QueueName[];
  onJobFailed?: (queue: QueueName, jobId: string | undefined, error: Error) => void;
}

export class BullMqQueueRuntime implements QueueRuntime {
  private readonly queues = new Map<QueueName, BullQueue>();
  private readonly workers = new Map<QueueName, BullWorker>();
  private readonly handlers = new Map<JobName, JobHandler<never>>();
  private readonly options: BullMqRuntimeOptions;
  private shuttingDown = false;

  constructor(options: BullMqRuntimeOptions) {
    this.options = options;
    for (const name of options.queues ?? QUEUE_NAMES) {
      this.queues.set(name, options.factories.createQueue(name, options.connection));
    }
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  register<T>(name: JobName, handler: JobHandler<T>): void {
    this.handlers.set(name, handler as JobHandler<never>);
  }

  /** Call once after registering handlers. */
  start(): void {
    for (const [queueName] of this.queues) {
      if (this.workers.has(queueName)) continue;
      const policy = QUEUE_POLICIES[queueName];

      const worker = this.options.factories.createWorker(
        queueName,
        async (job: BullJob) => {
          const handler = this.handlers.get(job.name as JobName);
          if (!handler) throw new Error(`No handler registered for ${job.name}`);

          const ctx: JobContext<never> = {
            id: job.id ?? 'unknown',
            name: job.name as JobName,
            payload: job.data as never,
            // BullMQ counts completed attempts; the port counts the current one.
            attempt: job.attemptsMade + 1,
            maxAttempts: policy.attempts,
            updateProgress: (progress) => job.updateProgress(progress as number | object),
            log: (message) => void job.log(message),
          };

          try {
            return await handler(ctx);
          } catch (err) {
            if (err instanceof NonRetryableError && this.options.factories.createUnrecoverableError) {
              throw this.options.factories.createUnrecoverableError(err.message);
            }
            throw err;
          }
        },
        {
          concurrency: policy.concurrency,
          limiter: policy.rateLimit
            ? { max: policy.rateLimit.max, duration: policy.rateLimit.windowMs }
            : undefined,
          // Draining on shutdown depends on this: BullMQ waits for active jobs
          // when `close()` is called without force.
          autorun: true,
        },
        this.options.connection,
      );

      worker.on('failed', ((job: BullJob | undefined, error: Error) => {
        this.options.onJobFailed?.(queueName, job?.id, error);
      }) as never);

      this.workers.set(queueName, worker);
    }
  }

  async add<T>(name: JobName, payload: T, options: AddJobOptions = {}): Promise<string> {
    if (this.shuttingDown) throw new Error('Runtime is shutting down; refusing new jobs');

    const queueName = JOB_QUEUE[name];
    const queue = this.queues.get(queueName);
    if (!queue) throw new Error(`Queue ${queueName} is not started in this process`);

    const policy = QUEUE_POLICIES[queueName];
    const job = await queue.add(name, payload, {
      jobId: options.jobId,
      delay: options.delayMs,
      priority: options.priority,
      attempts: options.attempts ?? policy.attempts,
      backoff: { type: 'exponential', delay: policy.backoffMs },
      removeOnComplete: policy.keepCompleted,
      removeOnFail: policy.keepFailed,
    });

    return job.id ?? (options.jobId ?? `${name}:unknown`);
  }

  /**
   * Graceful shutdown: stop accepting work, let in-flight jobs finish.
   *
   * Force-closing would abandon an active crawl with rows left IN_PROGRESS.
   * They would be reclaimed on resume, but only after the stalled-job timeout —
   * so a clean drain is worth waiting for.
   */
  async shutdown(timeoutMs = 30_000): Promise<void> {
    this.shuttingDown = true;
    const closes = [...this.workers.values()].map((worker) => worker.close());
    await Promise.race([
      Promise.all(closes),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
  }
}
