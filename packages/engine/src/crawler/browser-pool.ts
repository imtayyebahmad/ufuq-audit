/**
 * Bounded resource pool for browser contexts.
 *
 * Unbounded Playwright is the fastest way to OOM a worker: each context holds
 * its own cookie jar, cache, and renderer process memory, and contexts leak
 * slowly under sustained use. Two limits matter, and both are here:
 *
 *   1. **Concurrency** — never more than `maxContexts` alive at once.
 *   2. **Recycling** — retire a context after `maxUsesPerContext` pages, which
 *      bounds the leak rather than trying to eliminate it.
 *
 * Generic over the resource so the whole thing is testable without a browser.
 */

export interface PoolOptions<T> {
  /** Create a fresh resource. */
  create(): Promise<T>;
  /** Tear one down. Must not throw in a way that blocks the pool. */
  destroy(resource: T): Promise<void>;
  /** Optional liveness check before handing a resource out. */
  validate?(resource: T): Promise<boolean>;
  maxContexts?: number;
  /** Retire after this many acquisitions. Bounds slow memory growth. */
  maxUsesPerContext?: number;
  /** Destroy a resource unused for this long. */
  idleTimeoutMs?: number;
  /** Reject rather than queue forever when the pool is saturated. */
  acquireTimeoutMs?: number;
  now?: () => number;
}

export interface PoolStats {
  created: number;
  destroyed: number;
  recycled: number;
  acquired: number;
  released: number;
  /** Acquisitions that had to wait for a free slot. */
  queued: number;
  timeouts: number;
  validationFailures: number;
  inUse: number;
  idle: number;
}

interface Entry<T> {
  resource: T;
  uses: number;
  lastUsedAt: number;
}

export class ResourceExhaustedError extends Error {
  constructor(waitedMs: number) {
    super(`Timed out after ${waitedMs}ms waiting for a browser context`);
    this.name = 'ResourceExhaustedError';
  }
}

export class BrowserPool<T> {
  private readonly options: Required<Omit<PoolOptions<T>, 'validate'>> & Pick<PoolOptions<T>, 'validate'>;
  private readonly idle: Entry<T>[] = [];
  private readonly inUse = new Set<T>();
  private readonly waiters: Array<{
    resolve: (entry: Entry<T>) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout> | null;
  }> = [];

  private readonly counters: Omit<PoolStats, 'inUse' | 'idle'> = {
    created: 0, destroyed: 0, recycled: 0, acquired: 0, released: 0,
    queued: 0, timeouts: 0, validationFailures: 0,
  };

  private closed = false;

  constructor(options: PoolOptions<T>) {
    this.options = {
      create: options.create,
      destroy: options.destroy,
      validate: options.validate,
      maxContexts: options.maxContexts ?? 2,
      maxUsesPerContext: options.maxUsesPerContext ?? 20,
      idleTimeoutMs: options.idleTimeoutMs ?? 30_000,
      acquireTimeoutMs: options.acquireTimeoutMs ?? 30_000,
      now: options.now ?? Date.now,
    };
  }

  get size(): number {
    return this.idle.length + this.inUse.size;
  }

  stats(): PoolStats {
    return { ...this.counters, inUse: this.inUse.size, idle: this.idle.length };
  }

  async acquire(): Promise<T> {
    if (this.closed) throw new Error('Pool is closed');

    this.evictIdle();

    // Reuse an idle context if one is healthy.
    while (this.idle.length > 0) {
      const entry = this.idle.pop()!;
      if (this.options.validate && !(await this.options.validate(entry.resource).catch(() => false))) {
        this.counters.validationFailures++;
        await this.discard(entry);
        continue;
      }
      return this.checkout(entry);
    }

    if (this.size < this.options.maxContexts) {
      const resource = await this.options.create();
      this.counters.created++;
      return this.checkout({ resource, uses: 0, lastUsedAt: this.options.now() });
    }

    // Saturated: wait for a release, but never indefinitely — a wedged context
    // would otherwise stall the whole crawl behind it.
    this.counters.queued++;
    const startedAt = this.options.now();
    const entry = await new Promise<Entry<T>>((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: null as ReturnType<typeof setTimeout> | null,
      };
      if (this.options.acquireTimeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          this.counters.timeouts++;
          reject(new ResourceExhaustedError(this.options.now() - startedAt));
        }, this.options.acquireTimeoutMs);
        // Deliberately NOT unref'd: this timer is the only thing that will ever
        // settle the promise when the pool is saturated. Unref'ing it lets the
        // process exit with the acquisition still pending, which shows up as a
        // silently hung crawl. It is always cleared on resolve or reject.

      }
      this.waiters.push(waiter);
    });

    return this.checkout(entry);
  }

  private checkout(entry: Entry<T>): T {
    entry.uses++;
    entry.lastUsedAt = this.options.now();
    this.inUse.add(entry.resource);
    this.counters.acquired++;
    this.entryFor.set(entry.resource, entry);
    return entry.resource;
  }

  private readonly entryFor = new Map<T, Entry<T>>();

  /**
   * Return a context to the pool.
   *
   * `broken: true` destroys it instead of reusing it — a context that threw
   * mid-navigation may hold a hung page, and handing it to the next URL turns
   * one failure into a cascade.
   */
  async release(resource: T, broken = false): Promise<void> {
    const entry = this.entryFor.get(resource);
    this.inUse.delete(resource);
    this.counters.released++;
    if (!entry) return;
    this.entryFor.delete(resource);

    const exhausted = entry.uses >= this.options.maxUsesPerContext;
    if (broken || exhausted || this.closed) {
      if (exhausted && !broken) this.counters.recycled++;
      await this.discard(entry);
      // Replace it so a waiter is not stuck behind a context we just retired.
      await this.serveNextWaiter();
      return;
    }

    entry.lastUsedAt = this.options.now();

    const waiter = this.waiters.shift();
    if (waiter) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve(entry);
      return;
    }
    this.idle.push(entry);
  }

  private async serveNextWaiter(): Promise<void> {
    const waiter = this.waiters.shift();
    if (!waiter) return;
    try {
      const resource = await this.options.create();
      this.counters.created++;
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve({ resource, uses: 0, lastUsedAt: this.options.now() });
    } catch (err) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private async discard(entry: Entry<T>): Promise<void> {
    this.counters.destroyed++;
    // A destroy failure must not propagate: the pool has already forgotten it.
    await this.options.destroy(entry.resource).catch(() => undefined);
  }

  private evictIdle(): void {
    if (this.options.idleTimeoutMs <= 0) return;
    const cutoff = this.options.now() - this.options.idleTimeoutMs;
    for (let i = this.idle.length - 1; i >= 0; i--) {
      const entry = this.idle[i]!;
      if (entry.lastUsedAt <= cutoff) {
        this.idle.splice(i, 1);
        void this.discard(entry);
      }
    }
  }

  /** Run a function with a pooled resource, releasing it however it ends. */
  async use<R>(fn: (resource: T) => Promise<R>): Promise<R> {
    const resource = await this.acquire();
    try {
      const result = await fn(resource);
      await this.release(resource);
      return result;
    } catch (err) {
      await this.release(resource, true);
      throw err;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(new Error('Pool closed while waiting for a context'));
    }
    const entries = this.idle.splice(0);
    for (const resource of this.inUse) {
      const entry = this.entryFor.get(resource);
      if (entry) entries.push(entry);
    }
    this.inUse.clear();
    this.entryFor.clear();
    await Promise.all(entries.map((entry) => this.discard(entry)));
  }
}
