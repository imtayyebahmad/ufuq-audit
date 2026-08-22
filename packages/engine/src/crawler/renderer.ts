import { BrowserPool, type PoolStats } from './browser-pool.ts';

/**
 * Rendering port.
 *
 * The crawler depends on this, not on Playwright, so the escalation path is
 * exercisable without a browser binary — the same reasoning that made
 * `CrawlStore` and `AuditPersistence` ports.
 */

export interface RenderRequest {
  url: string;
  userAgent: string;
  timeoutMs: number;
  /** Playwright's load state. `networkidle` is slow; `domcontentloaded` misses hydration. */
  waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit';
  /** Extra settle time after `waitUntil`, for frameworks that hydrate late. */
  settleMs?: number;
  viewport?: { width: number; height: number };
  /** Block images/fonts/media. Roughly halves render time; DOM is unaffected. */
  blockResources?: boolean;
}

export interface RenderResult {
  html: string | null;
  status: number | null;
  finalUrl: string;
  headers: Record<string, string>;
  timingMs: number;
  consoleErrors: string[];
  error: string | null;
}

export interface Renderer {
  render(request: RenderRequest): Promise<RenderResult>;
  stats(): PoolStats | null;
  close(): Promise<void>;
}

/** Rendering disabled. Every request declines rather than failing. */
export class NullRenderer implements Renderer {
  async render(request: RenderRequest): Promise<RenderResult> {
    return {
      html: null,
      status: null,
      finalUrl: request.url,
      headers: {},
      timingMs: 0,
      consoleErrors: [],
      error: 'No renderer configured',
    };
  }
  stats(): PoolStats | null {
    return null;
  }
  async close(): Promise<void> {}
}

// ---------------------------------------------------------------------------
//  Playwright adapter
// ---------------------------------------------------------------------------

/**
 * Structural types for the slice of Playwright used here, so this module
 * type-checks and imports cleanly without the package installed.
 *
 * NOTE: the adapter below has never been executed in this repository —
 * Playwright and its browser binaries are not installed. The pool, the
 * heuristic, and the crawler integration are all covered by tests through the
 * `Renderer` port; this class is the thin, unverified edge.
 */
export interface PlaywrightResponseLike {
  status(): number;
  url(): string;
  headers(): Record<string, string>;
}

export interface PlaywrightPageLike {
  goto(url: string, options: Record<string, unknown>): Promise<PlaywrightResponseLike | null>;
  content(): Promise<string>;
  waitForTimeout(ms: number): Promise<void>;
  route(pattern: string, handler: (route: PlaywrightRouteLike) => unknown): Promise<void>;
  on(event: 'console', handler: (message: { type(): string; text(): string }) => void): void;
  close(): Promise<void>;
}

export interface PlaywrightRouteLike {
  request(): { resourceType(): string };
  abort(): Promise<void>;
  continue(): Promise<void>;
}

export interface PlaywrightContextLike {
  newPage(): Promise<PlaywrightPageLike>;
  close(): Promise<void>;
}

export interface PlaywrightBrowserLike {
  newContext(options: Record<string, unknown>): Promise<PlaywrightContextLike>;
  isConnected(): boolean;
  close(): Promise<void>;
}

export interface PlaywrightRendererOptions {
  browser: PlaywrightBrowserLike;
  maxContexts?: number;
  maxUsesPerContext?: number;
  acquireTimeoutMs?: number;
  idleTimeoutMs?: number;
  defaultViewport?: { width: number; height: number };
}

const BLOCKED_RESOURCE_TYPES = new Set(['image', 'media', 'font']);

export class PlaywrightRenderer implements Renderer {
  private readonly browser: PlaywrightBrowserLike;
  private readonly pool: BrowserPool<PlaywrightContextLike>;
  private readonly defaultViewport: { width: number; height: number };

  constructor(options: PlaywrightRendererOptions) {
    this.browser = options.browser;
    this.defaultViewport = options.defaultViewport ?? { width: 1366, height: 768 };

    this.pool = new BrowserPool<PlaywrightContextLike>({
      create: () =>
        this.browser.newContext({
          viewport: this.defaultViewport,
          // Trimming these keeps context memory down across a long crawl.
          javaScriptEnabled: true,
          bypassCSP: false,
          serviceWorkers: 'block',
        }),
      destroy: (context) => context.close(),
      validate: async () => this.browser.isConnected(),
      maxContexts: options.maxContexts ?? 2,
      maxUsesPerContext: options.maxUsesPerContext ?? 20,
      acquireTimeoutMs: options.acquireTimeoutMs ?? 30_000,
      idleTimeoutMs: options.idleTimeoutMs ?? 30_000,
    });
  }

  async render(request: RenderRequest): Promise<RenderResult> {
    const startedAt = Date.now();
    const consoleErrors: string[] = [];

    try {
      return await this.pool.use(async (context) => {
        const page = await context.newPage();
        try {
          page.on('console', (message) => {
            if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 500));
          });

          if (request.blockResources !== false) {
            await page.route('**/*', async (route) => {
              if (BLOCKED_RESOURCE_TYPES.has(route.request().resourceType())) await route.abort();
              else await route.continue();
            });
          }

          const response = await page.goto(request.url, {
            waitUntil: request.waitUntil ?? 'networkidle',
            timeout: request.timeoutMs,
          });

          // Frameworks that hydrate after the network settles need a beat more.
          if (request.settleMs) await page.waitForTimeout(request.settleMs);

          const html = await page.content();
          return {
            html,
            status: response?.status() ?? null,
            finalUrl: response?.url() ?? request.url,
            headers: response?.headers() ?? {},
            timingMs: Date.now() - startedAt,
            consoleErrors,
            error: null,
          };
        } finally {
          await page.close().catch(() => undefined);
        }
      });
    } catch (err) {
      // Never throws: a render failure degrades that page to its static HTML
      // rather than failing the crawl.
      return {
        html: null,
        status: null,
        finalUrl: request.url,
        headers: {},
        timingMs: Date.now() - startedAt,
        consoleErrors,
        error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      };
    }
  }

  stats(): PoolStats {
    return this.pool.stats();
  }

  async close(): Promise<void> {
    await this.pool.close();
    await this.browser.close().catch(() => undefined);
  }
}
