import { extractBaseHref, extractCanonical, extractLinks, extractMetaRobots } from '../extractors/links.ts';
import { DEFAULT_USER_AGENT, fetchUrl, HostRateLimiter, type FetchOptions, type FetchResult } from './fetcher.ts';
import { Frontier, type FrontierPolicy, type RejectReason } from './frontier.ts';
import { normalizeAndHash, urlHash } from './normalize.ts';
import {
  discoverSitemapUrls,
  EMPTY_ROBOTS,
  getCrawlDelay,
  parseRobotsTxt,
  robotsPolicyForStatus,
  type RobotsTxt,
} from './robots.ts';
import { walkSitemaps } from './sitemap.ts';
import { DEFAULT_RENDER_POLICY, decideEscalation, type RenderPolicy } from './render-heuristic.ts';
import { NullRenderer, type Renderer } from './renderer.ts';
import { SITEMAP_DEPTH, type CrawlStore, type CrawlUrlRecord, type NewCrawlUrl } from './store.ts';

/**
 * Crawl orchestrator.
 *
 * One instance drives one audit's crawl. It owns no durable state — the
 * frontier lives in the `CrawlStore` — so a crashed run resumes simply by
 * constructing a new orchestrator over the same store. That is the whole
 * resumability story, and it is why `crawl.run` is one BullMQ job rather than
 * one job per URL (see docs/PHASE2.md §1).
 */

export interface CrawlConfig {
  startUrl: string;
  maxPages?: number;
  maxDepth?: number;
  concurrency?: number;
  /** Floor for the inter-request delay; `Crawl-delay` raises it, never lowers. */
  minDelayMs?: number;
  maxConcurrentPerHost?: number;
  respectRobots?: boolean;
  followSubdomains?: boolean;
  useSitemap?: boolean;
  includePatterns?: readonly string[];
  excludePatterns?: readonly string[];
  userAgent?: string;
  fetchOptions?: FetchOptions;
  /** JS-rendering tier. Omit to crawl static-only. */
  renderer?: Renderer;
  renderPolicy?: Partial<RenderPolicy>;
  /** Polled between batches; returning true stops the crawl cleanly. */
  shouldStop?: () => boolean | Promise<boolean>;
  onProgress?: (progress: CrawlProgress) => void;
}

export interface CrawlProgress {
  fetched: number;
  pending: number;
  errors: number;
  lastUrl: string;
}

export interface CrawlSummary {
  startUrl: string;
  origin: string;
  robots: RobotsTxt;
  robotsStatus: number | null;
  robotsPolicy: 'PARSE' | 'ALLOW_ALL' | 'DISALLOW_ALL';
  sitemapUrls: string[];
  sitemapUrlCount: number;
  sitemapErrors: string[];
  discovered: number;
  fetched: number;
  errors: number;
  blocked: number;
  skipped: number;
  bytesFetched: number;
  durationMs: number;
  rejections: Partial<Record<RejectReason, number>>;
  stoppedReason: 'COMPLETE' | 'PAGE_LIMIT' | 'CANCELLED' | 'ROBOTS_DISALLOW_ALL';
  resumed: boolean;
  /** Pages re-fetched through a browser. */
  pagesRendered: number;
  /** Escalations attempted that produced no usable HTML. */
  renderFailures: number;
  /** Why escalation was declined, tallied. Explains an unexpectedly low count. */
  renderDeclines: Record<string, number>;
}

/** Extraction the crawler itself needs. Full extraction lands in M3. */
export interface CrawledPage {
  urlHash: string;
  url: string;
  finalUrl: string;
  status: number | null;
  depth: number;
  html: string | null;
  canonical: string | null;
  metaRobots: string | null;
  xRobotsTag: string | null;
  contentType: string | null;
  bytes: number;
  responseTimeMs: number;
  redirectChain: FetchResult['redirectChain'];
  outboundLinks: string[];
  /** Full response headers — the security module reads HSTS/CSP/Server from here. */
  headers: Record<string, string>;
  /** Whether this page's HTML came from a static fetch or a browser. */
  renderMode: 'STATIC' | 'JS_RENDERED';
  /** Populated when escalation happened, for the crawl-coverage report. */
  renderReason: string | null;
}

export class Crawler {
  private readonly config: Required<
    Pick<CrawlConfig, 'maxPages' | 'maxDepth' | 'concurrency' | 'minDelayMs' | 'maxConcurrentPerHost' | 'respectRobots' | 'followSubdomains' | 'useSitemap' | 'userAgent'>
  > &
    CrawlConfig;

  private readonly pages: CrawledPage[] = [];
  private bytesFetched = 0;
  private pagesRendered = 0;
  private renderFailures = 0;
  private readonly renderDeclines: Record<string, number> = {};
  private readonly renderer: Renderer;
  private readonly renderPolicy: RenderPolicy;
  private readonly store: CrawlStore;

  constructor(config: CrawlConfig, store: CrawlStore) {
    this.store = store;
    this.renderer = config.renderer ?? new NullRenderer();
    this.renderPolicy = {
      ...DEFAULT_RENDER_POLICY,
      // A renderer being supplied at all is the signal that rendering is wanted;
      // the policy still decides which pages earn it.
      ...(config.renderer ? { mode: 'auto' as const, planAllows: true } : {}),
      ...config.renderPolicy,
    };
    this.config = {
      maxPages: 100,
      maxDepth: 5,
      concurrency: 4,
      minDelayMs: 100,
      maxConcurrentPerHost: 4,
      respectRobots: true,
      followSubdomains: false,
      useSitemap: true,
      userAgent: DEFAULT_USER_AGENT,
      ...config,
    };
  }

  /** Pages fetched during this run, in completion order. */
  get crawledPages(): readonly CrawledPage[] {
    return this.pages;
  }

  async run(): Promise<CrawlSummary> {
    const startedAt = Date.now();
    const origin = new URL(this.config.startUrl).origin;

    // A store that already holds rows means we are resuming a crashed run.
    const priorCounts = await this.store.counts();
    const resumed = priorCounts.total > 0;
    if (resumed) await this.store.reclaimStale();

    // ---- robots.txt ------------------------------------------------------
    const { robots, status: robotsStatus, policy: robotsPolicy } = await this.loadRobots(origin);

    if (robotsPolicy === 'DISALLOW_ALL') {
      return this.summarise({
        origin,
        robots,
        robotsStatus,
        robotsPolicy,
        sitemapUrls: [],
        sitemapUrlCount: 0,
        sitemapErrors: [],
        rejections: {},
        stoppedReason: 'ROBOTS_DISALLOW_ALL',
        startedAt,
        resumed,
      });
    }

    // Crawl-delay is a floor the site sets; never crawl faster than it asks.
    const crawlDelay = getCrawlDelay(robots, this.config.userAgent);
    const minDelayMs = Math.max(this.config.minDelayMs, (crawlDelay ?? 0) * 1000);

    const frontier = new Frontier({
      origin,
      maxDepth: this.config.maxDepth,
      maxPages: this.config.maxPages,
      followSubdomains: this.config.followSubdomains,
      includePatterns: this.config.includePatterns,
      excludePatterns: this.config.excludePatterns,
      respectRobots: this.config.respectRobots,
      robots,
      userAgent: this.config.userAgent,
    } satisfies FrontierPolicy);

    const limiter = new HostRateLimiter(minDelayMs, this.config.maxConcurrentPerHost);

    // ---- seed ------------------------------------------------------------
    // The seed goes through the frontier like any other URL. Exempting it
    // would let us crawl a site that has explicitly disallowed our user-agent.
    if (!resumed) {
      const seed = frontier.admit(this.config.startUrl, origin, 0, 0);
      if (seed.url && seed.urlHash) {
        await this.store.enqueue([
          {
            url: seed.url,
            urlHash: seed.urlHash,
            depth: 0,
            discoverySource: 'SEED',
            discoveredFromHash: null,
            status: seed.admitted ? 'PENDING' : 'BLOCKED_BY_ROBOTS',
            isAllowedByRobots: seed.admitted,
          },
        ]);
      }
    }

    let sitemapUrls: string[] = [];
    let sitemapUrlCount = 0;
    let sitemapErrors: string[] = [];
    if (this.config.useSitemap && !resumed) {
      const result = await this.seedFromSitemaps(robots, origin, frontier);
      sitemapUrls = result.sitemapUrls;
      sitemapUrlCount = result.count;
      sitemapErrors = result.errors;
    }

    // ---- main loop -------------------------------------------------------
    let stoppedReason: CrawlSummary['stoppedReason'] = 'COMPLETE';

    for (;;) {
      if (await this.shouldStop()) {
        stoppedReason = 'CANCELLED';
        break;
      }

      const counts = await this.store.counts();
      const done = counts.fetched + counts.error;
      if (done >= this.config.maxPages) {
        stoppedReason = 'PAGE_LIMIT';
        break;
      }
      if (counts.pending === 0) break;

      const batch = await this.store.claim(
        Math.min(this.config.concurrency, this.config.maxPages - done),
      );
      if (batch.length === 0) break;

      await Promise.all(batch.map((record) => this.processOne(record, frontier, limiter)));
    }

    await this.finalizeClickDepths(!resumed && stoppedReason === 'COMPLETE');

    return this.summarise({
      origin,
      robots,
      robotsStatus,
      robotsPolicy,
      sitemapUrls,
      sitemapUrlCount,
      sitemapErrors,
      rejections: frontier.stats(),
      stoppedReason,
      startedAt,
      resumed,
    });
  }

  // -------------------------------------------------------------------------

  private async shouldStop(): Promise<boolean> {
    return this.config.shouldStop ? Boolean(await this.config.shouldStop()) : false;
  }

  private async loadRobots(origin: string) {
    const robotsUrl = new URL('/robots.txt', origin).toString();
    const result = await fetchUrl(robotsUrl, {
      ...this.config.fetchOptions,
      userAgent: this.config.userAgent,
      maxRetries: 1,
    });

    const policy = robotsPolicyForStatus(result.error ? null : result.status);
    if (policy !== 'PARSE') {
      return { robots: EMPTY_ROBOTS, status: result.status, policy };
    }

    // fetchUrl gates bodies to text/html, and robots.txt is text/plain, so the
    // document itself has to be read directly.
    let body = result.body;
    if (body === null) {
      const raw = await fetch(robotsUrl, {
        headers: { 'User-Agent': this.config.userAgent },
        signal: AbortSignal.timeout(this.config.fetchOptions?.timeoutMs ?? 20_000),
      }).catch(() => null);
      body = raw ? await raw.text().catch(() => null) : null;
    }

    return { robots: body ? parseRobotsTxt(body) : EMPTY_ROBOTS, status: result.status, policy };
  }

  private async seedFromSitemaps(robots: RobotsTxt, origin: string, frontier: Frontier) {
    const candidates = discoverSitemapUrls(robots, origin);

    const walked = await walkSitemaps(
      candidates,
      async (url) => {
        const res = await fetch(url, {
          headers: { 'User-Agent': this.config.userAgent },
          signal: AbortSignal.timeout(this.config.fetchOptions?.timeoutMs ?? 20_000),
        }).catch(() => null);
        if (!res || !res.ok) return null;
        return Buffer.from(await res.arrayBuffer());
      },
      { maxUrls: this.config.maxPages * 2 },
    );

    const admitted: NewCrawlUrl[] = [];
    let seen = (await this.store.counts()).total;

    for (const entry of walked.urls) {
      // Admitted at depth 0 so a site's own declared URLs are never rejected as
      // TOO_DEEP, but stored at SITEMAP_DEPTH: being listed in a sitemap says
      // nothing about click depth.
      const verdict = frontier.admit(entry.loc, origin, 0, seen);
      if (!verdict.url || !verdict.urlHash) continue;
      admitted.push({
        url: verdict.url,
        urlHash: verdict.urlHash,
        depth: SITEMAP_DEPTH,
        discoverySource: 'SITEMAP',
        discoveredFromHash: null,
        status: verdict.admitted ? 'PENDING' : 'BLOCKED_BY_ROBOTS',
        isAllowedByRobots: verdict.admitted,
      });
      if (verdict.admitted) seen++;
    }

    await this.store.enqueue(admitted);
    return {
      sitemapUrls: walked.visited.map((v) => v.url),
      count: walked.urls.length,
      errors: [...walked.errors, ...walked.visited.flatMap((v) => v.errors)],
    };
  }

  private async processOne(record: CrawlUrlRecord, frontier: Frontier, limiter: HostRateLimiter) {
    const host = safeHost(record.url);
    await limiter.acquire(host);

    let result: FetchResult;
    try {
      result = await fetchUrl(record.url, {
        ...this.config.fetchOptions,
        userAgent: this.config.userAgent,
      });
    } finally {
      limiter.release(host);
    }

    this.bytesFetched += result.bytes;

    if (result.error) {
      await this.store.update(record.urlHash, {
        status: 'ERROR',
        errorMessage: result.error,
        attempts: result.attempts,
        responseTimeMs: result.timingMs,
        redirectChain: result.redirectChain.length ? result.redirectChain : null,
        fetchedAt: new Date(),
      });
      this.config.onProgress?.(await this.progress(record.url));
      return;
    }

    await this.store.update(record.urlHash, {
      status: 'FETCHED',
      httpStatus: result.status,
      contentType: result.contentType,
      contentLength: result.bytes,
      responseTimeMs: result.timingMs,
      attempts: result.attempts,
      redirectTarget: result.redirectChain.length ? result.finalUrl : null,
      redirectChain: result.redirectChain.length ? result.redirectChain : null,
      errorMessage: result.isRedirectLoop ? 'Redirect loop' : null,
      fetchedAt: new Date(),
    });


    // ---- escalate to a browser when the static HTML looks like a shell ----
    let html = result.body;
    let renderMode: 'STATIC' | 'JS_RENDERED' = 'STATIC';
    let renderReason: string | null = null;

    const decision = decideEscalation(
      { html: result.body, contentType: result.contentType, httpStatus: result.status, renderedSoFar: this.pagesRendered },
      this.renderPolicy,
    );

    if (decision.declinedBy) {
      this.renderDeclines[decision.declinedBy] = (this.renderDeclines[decision.declinedBy] ?? 0) + 1;
    }

    if (decision.escalate) {
      const rendered = await this.renderer.render({
        url: result.finalUrl,
        userAgent: this.config.userAgent,
        timeoutMs: this.config.fetchOptions?.timeoutMs ?? 30_000,
      });

      if (rendered.html !== null) {
        html = rendered.html;
        renderMode = 'JS_RENDERED';
        renderReason = decision.reason;
        this.pagesRendered++;
        this.bytesFetched += Buffer.byteLength(rendered.html, 'utf8');
      } else {
        // A render failure degrades this page to its static HTML rather than
        // failing it: a partially-analysed page beats a missing one.
        this.renderFailures++;
      }
    }

    const page: CrawledPage = {
      urlHash: record.urlHash,
      url: record.url,
      finalUrl: result.finalUrl,
      status: result.status,
      depth: record.depth,
      html,
      canonical: html ? extractCanonical(html) : null,
      metaRobots: html ? extractMetaRobots(html) : null,
      xRobotsTag: result.headers['x-robots-tag'] ?? null,
      contentType: result.contentType,
      bytes: result.bytes,
      responseTimeMs: result.timingMs,
      redirectChain: result.redirectChain,
      outboundLinks: [],
      headers: result.headers,
      renderMode,
      renderReason,
    };

    // ---- expand the frontier ---------------------------------------------
    // Uses the rendered DOM when there is one, which is the entire point:
    // a client-side router's links exist only after hydration.
    if (html) {
      const base = extractBaseHref(html, result.finalUrl);
      const discovered: NewCrawlUrl[] = [];
      let seen = (await this.store.counts()).total;

      // A parent with no known click path cannot confer one. This is only a
      // provisional value; finalizeClickDepths computes the real answer.
      const childDepth = record.depth < 0 ? 1 : record.depth + 1;

      for (const link of extractLinks(html)) {
        const verdict = frontier.admit(link.href, base, childDepth, seen);
        if (verdict.url) page.outboundLinks.push(verdict.url);
        if (!verdict.url || !verdict.urlHash) continue;
        if (!verdict.admitted && verdict.reason !== 'BLOCKED_BY_ROBOTS') continue;

        discovered.push({
          url: verdict.url,
          urlHash: verdict.urlHash,
          depth: childDepth,
          discoverySource: 'INTERNAL_LINK',
          discoveredFromHash: record.urlHash,
          status: verdict.admitted ? 'PENDING' : 'BLOCKED_BY_ROBOTS',
          isAllowedByRobots: verdict.admitted,
        });
        if (verdict.admitted) seen++;
      }
      await this.store.enqueue(discovered);
    }

    // A same-site redirect target is a page in its own right.
    if (result.redirectChain.length > 0 && !result.isRedirectLoop) {
      const verdict = frontier.admit(result.finalUrl, record.url, Math.max(0, record.depth), (await this.store.counts()).total);
      if (verdict.admitted && verdict.url && verdict.urlHash) {
        await this.store.enqueue([
          {
            url: verdict.url,
            urlHash: verdict.urlHash,
            depth: record.depth,
            discoverySource: 'REDIRECT',
            discoveredFromHash: record.urlHash,
          },
        ]);
      }
    }

    this.pages.push(page);
    this.config.onProgress?.(await this.progress(record.url));
  }

  private async progress(lastUrl: string): Promise<CrawlProgress> {
    const counts = await this.store.counts();
    return { fetched: counts.fetched, pending: counts.pending, errors: counts.error, lastUrl };
  }


  /**
   * Recompute click depth by breadth-first search over the internal link graph.
   *
   * Incremental depth assignment is order-dependent: with concurrency > 1 a
   * page can be claimed before the page that links to it has been parsed, so
   * whichever discovery happened to land first decides the depth. Since
   * `links.click-depth-excessive` and `links.orphan-page` both key off this
   * number, it has to be a property of the graph rather than of the schedule.
   *
   * The BFS result is authoritative for a complete run: provisional depths can
   * be too LOW as well as too high (a page first discovered via an orphan gets
   * depth 1), so "only lower" would preserve exactly the wrong answers.
   * Anything the BFS cannot reach has no click path from the seed and is marked
   * SITEMAP_DEPTH — an orphan.
   *
   * On a resumed run the in-memory page set is incomplete, so the pass degrades
   * to lowering only and never marks orphans. M3 persists the link graph on
   * `AuditPage`, which removes the caveat.
   */
  private async finalizeClickDepths(authoritative: boolean): Promise<void> {
    if (this.pages.length === 0) return;

    const seed = normalizeAndHash(this.config.startUrl);
    if (!seed) return;

    const edges = new Map<string, string[]>();
    for (const page of this.pages) {
      edges.set(page.urlHash, page.outboundLinks.map((link) => urlHash(link)));
    }

    const depths = new Map<string, number>([[seed.hash, 0]]);
    let level = [seed.hash];
    let depth = 0;

    while (level.length > 0) {
      depth++;
      const next: string[] = [];
      for (const hash of level) {
        for (const child of edges.get(hash) ?? []) {
          if (depths.has(child)) continue;
          depths.set(child, depth);
          next.push(child);
        }
      }
      level = next;
    }

    for (const row of await this.store.all()) {
      const clickDepth = depths.get(row.urlHash);

      if (clickDepth !== undefined) {
        const shouldWrite = authoritative ? clickDepth !== row.depth : row.depth < 0 || clickDepth < row.depth;
        if (shouldWrite) await this.store.update(row.urlHash, { depth: clickDepth });
        continue;
      }

      // Unreachable from the seed: no click path exists.
      if (authoritative && row.depth >= 0) {
        await this.store.update(row.urlHash, { depth: SITEMAP_DEPTH });
      }
    }
  }

  private async summarise(input: {
    origin: string;
    robots: RobotsTxt;
    robotsStatus: number | null;
    robotsPolicy: CrawlSummary['robotsPolicy'];
    sitemapUrls: string[];
    sitemapUrlCount: number;
    sitemapErrors: string[];
    rejections: Partial<Record<RejectReason, number>>;
    stoppedReason: CrawlSummary['stoppedReason'];
    startedAt: number;
    resumed: boolean;
  }): Promise<CrawlSummary> {
    const counts = await this.store.counts();
    return {
      startUrl: this.config.startUrl,
      origin: input.origin,
      robots: input.robots,
      robotsStatus: input.robotsStatus,
      robotsPolicy: input.robotsPolicy,
      sitemapUrls: input.sitemapUrls,
      sitemapUrlCount: input.sitemapUrlCount,
      sitemapErrors: input.sitemapErrors,
      discovered: counts.total,
      fetched: counts.fetched,
      errors: counts.error,
      blocked: counts.blocked,
      skipped: counts.skipped,
      bytesFetched: this.bytesFetched,
      durationMs: Date.now() - input.startedAt,
      rejections: input.rejections,
      stoppedReason: input.stoppedReason,
      resumed: input.resumed,
      pagesRendered: this.pagesRendered,
      renderFailures: this.renderFailures,
      renderDeclines: { ...this.renderDeclines },
    };
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown';
  }
}
