/**
 * Cooperative cancellation.
 *
 * A crawl is a long-running loop inside one job, so cancelling it cannot mean
 * killing a process — that would strand rows IN_PROGRESS and leave the audit
 * in CRAWLING forever. Instead the crawler polls a token between batches and
 * unwinds cleanly, which is why `Crawler` takes `shouldStop` rather than an
 * AbortSignal it would have to check mid-fetch.
 *
 * The registry is a port because the flag has to be visible to a *different
 * process* than the one running the crawl: the API sets it, the worker reads
 * it. Redis in production, in-memory in tests.
 */

export type CancelReason = 'USER_REQUESTED' | 'TIMEOUT' | 'SHUTDOWN' | 'QUOTA_EXCEEDED';

export interface CancellationRegistry {
  /** Request cancellation of an audit. Safe to call repeatedly. */
  cancel(auditId: string, reason: CancelReason): Promise<void>;
  /** Null when the audit has not been cancelled. */
  reasonFor(auditId: string): Promise<CancelReason | null>;
  clear(auditId: string): Promise<void>;
}

export class InMemoryCancellationRegistry implements CancellationRegistry {
  private readonly flags = new Map<string, CancelReason>();

  async cancel(auditId: string, reason: CancelReason): Promise<void> {
    // First reason wins: a user cancel followed by the deadline elapsing
    // should still report USER_REQUESTED.
    if (!this.flags.has(auditId)) this.flags.set(auditId, reason);
  }

  async reasonFor(auditId: string): Promise<CancelReason | null> {
    return this.flags.get(auditId) ?? null;
  }

  async clear(auditId: string): Promise<void> {
    this.flags.delete(auditId);
  }
}

/**
 * Redis-backed registry.
 *
 * Keys expire so a crashed worker cannot leave a permanent tombstone that
 * cancels a later audit reusing the id.
 */
export interface RedisLike {
  set(key: string, value: string, mode: 'EX', seconds: number, nx?: 'NX'): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
}

export class RedisCancellationRegistry implements CancellationRegistry {
  private readonly redis: RedisLike;
  private readonly ttlSeconds: number;

  constructor(redis: RedisLike, ttlSeconds = 86_400) {
    this.redis = redis;
    this.ttlSeconds = ttlSeconds;
  }

  private key(auditId: string): string {
    return `ufuq:cancel:${auditId}`;
  }

  async cancel(auditId: string, reason: CancelReason): Promise<void> {
    // NX so the first reason wins, matching the in-memory implementation.
    await this.redis.set(this.key(auditId), reason, 'EX', this.ttlSeconds, 'NX');
  }

  async reasonFor(auditId: string): Promise<CancelReason | null> {
    return (await this.redis.get(this.key(auditId))) as CancelReason | null;
  }

  async clear(auditId: string): Promise<void> {
    await this.redis.del(this.key(auditId));
  }
}

export interface CancellationTokenOptions {
  auditId: string;
  registry: CancellationRegistry;
  /** Wall-clock budget from creation. Omit for no deadline. */
  timeoutMs?: number;
  /** Minimum gap between registry reads. The crawler polls every batch. */
  pollIntervalMs?: number;
  now?: () => number;
}

/**
 * Poll-throttled view of one audit's cancellation state.
 *
 * The crawler asks between every batch, which on a fast site is hundreds of
 * times a second; without throttling that is hundreds of Redis round-trips for
 * a flag that changes at most once.
 */
export class CancellationToken {
  private readonly auditId: string;
  private readonly registry: CancellationRegistry;
  private readonly deadline: number | null;
  private readonly pollIntervalMs: number;
  private readonly now: () => number;

  private lastPolledAt = 0;
  /** Distinct from `lastPolledAt === 0`: a clock may legitimately read zero. */
  private hasPolled = false;
  private cached: CancelReason | null = null;

  constructor(options: CancellationTokenOptions) {
    this.auditId = options.auditId;
    this.registry = options.registry;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.now = options.now ?? Date.now;
    this.deadline = options.timeoutMs === undefined ? null : this.now() + options.timeoutMs;
  }

  /** Reason, or null. Reads the registry at most once per poll interval. */
  async reason(): Promise<CancelReason | null> {
    if (this.cached !== null) return this.cached;

    // The deadline is local, so it is checked on every call regardless of the
    // poll throttle — a timeout must not wait on a Redis round-trip.
    if (this.deadline !== null && this.now() >= this.deadline) {
      this.cached = 'TIMEOUT';
      await this.registry.cancel(this.auditId, 'TIMEOUT');
      return this.cached;
    }

    if (this.hasPolled && this.now() - this.lastPolledAt < this.pollIntervalMs) return null;

    this.hasPolled = true;
    this.lastPolledAt = this.now();
    this.cached = await this.registry.reasonFor(this.auditId);
    return this.cached;
  }

  async isCancelled(): Promise<boolean> {
    return (await this.reason()) !== null;
  }

  /** Bound directly to `CrawlConfig.shouldStop`. */
  get shouldStop(): () => Promise<boolean> {
    return () => this.isCancelled();
  }

  /** Reason observed so far, without polling. */
  get observedReason(): CancelReason | null {
    return this.cached;
  }
}
