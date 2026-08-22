import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RenderRequest, RenderResult, Renderer } from '../../src/crawler/renderer.ts';
import type { PoolStats } from '../../src/crawler/browser-pool.ts';

/**
 * SPA fixture — a client-rendered site whose content exists only after
 * hydration.
 *
 * Deliberately a *separate* server from the main fixture. Adding these pages to
 * `site.ts` would change page counts and finding sets in M2, M3, and M4, whose
 * oracle is an exact match — the fixture is shared infrastructure and should
 * not shift under milestones that are already green.
 */

export interface SpaPage {
  path: string;
  /** What the server returns: a shell with no real content. */
  shell: string;
  /** What a browser would produce after hydration. */
  rendered: string;
  note?: string;
}

const APP_SHELL = (extra = '') => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Ufuq SPA Fixture</title>
<script src="/static/vendor.js"></script>
<script src="/static/app.js"></script>
${extra}
</head>
<body>
  <div id="root"></div>
  <noscript>You need to enable JavaScript to run this app.</noscript>
  <script>window.__INITIAL_STATE__ = {"ready":false};</script>
</body>
</html>`;

function renderedPage(title: string, body: string, links: string[]): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title>
<meta name="description" content="Client-rendered content that only exists after the framework hydrates the page.">
<link rel="canonical" href="http://HOST${links[0] ?? '/'}">
</head>
<body>
  <div id="root">
    <h1>${title}</h1>
    <h2>What is client-side rendering?</h2>
    <p>Client-side rendering builds the page in the browser after the initial HTML arrives, which means a crawler that only reads the server response sees an empty shell rather than the content a user would read.</p>
    <p>${body}</p>
    <ul>${links.map((l) => `<li><a href="${l}">${l}</a></li>`).join('')}</ul>
  </div>
</body>
</html>`;
}

export const SPA_PAGES: SpaPage[] = [
  {
    path: '/',
    note: 'Shell only. Its links exist solely in the hydrated DOM.',
    shell: APP_SHELL(),
    rendered: renderedPage(
      'Ufuq SPA Fixture — Home',
      'This paragraph is injected by the framework and is invisible to a static fetch.',
      ['/products', '/about'],
    ),
  },
  {
    path: '/products',
    shell: APP_SHELL(),
    rendered: renderedPage(
      'Products — Ufuq SPA Fixture',
      'A product listing rendered entirely on the client from a JSON payload.',
      ['/products/alpha', '/'],
    ),
  },
  {
    path: '/products/alpha',
    shell: APP_SHELL(),
    rendered: renderedPage('Alpha — Ufuq SPA Fixture', 'Detail page reachable only through the client-side router.', ['/products']),
  },
  {
    path: '/about',
    shell: APP_SHELL(),
    rendered: renderedPage('About — Ufuq SPA Fixture', 'Static-looking copy that is nonetheless injected at runtime.', ['/']),
  },
  {
    path: '/static-page',
    note: 'Server-rendered. Must NOT be escalated — the control case.',
    shell: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Server-rendered page</title>
<meta name="description" content="Fully server-rendered content that needs no browser to read."></head>
<body><h1>Server-rendered</h1>
<h2>Why does this page not need rendering?</h2>
<p>Every word here is present in the server response, so escalating it to a browser would spend fifty times the budget to learn nothing new. ${'The heuristic must recognise complete content and decline. '.repeat(8)}</p>
<a href="/">Home</a><a href="/about">About</a></body></html>`,
    rendered: '',
  },
];

export interface SpaFixtureServer {
  origin: string;
  port: number;
  /** Paths requested from the HTTP server (static fetches only). */
  requests: string[];
  server: Server;
  close(): Promise<void>;
}

export async function startSpaFixtureServer(): Promise<SpaFixtureServer> {
  const byPath = new Map(SPA_PAGES.map((page) => [page.path, page]));
  const requests: string[] = [];
  let host = '';

  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    requests.push(path);

    if (path === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('User-agent: *\nAllow: /\n');
      return;
    }
    if (path.startsWith('/static/')) {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(`/* ${'bundle '.repeat(400)} */`);
      return;
    }

    const page = byPath.get(path);
    if (!page) {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><title>404</title>Not found');
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page.shell.replaceAll('HOST', host));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  host = `127.0.0.1:${address.port}`;

  return {
    origin: `http://${host}`,
    port: address.port,
    requests,
    server,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

// ---------------------------------------------------------------------------
//  Scripted renderer
// ---------------------------------------------------------------------------

export interface ScriptedRendererOptions {
  host: string;
  /** Fail the first N renders, to exercise the degrade-to-static path. */
  failFirst?: number;
  /** Milliseconds to report; the renderer does not actually wait. */
  latencyMs?: number;
}

/**
 * Stands in for Playwright: returns the hydrated HTML the real browser would
 * have produced. Lets the escalation path, the frontier expansion from a
 * rendered DOM, and the failure fallback all be verified with no browser.
 */
export class ScriptedRenderer implements Renderer {
  readonly rendered: string[] = [];
  private failuresRemaining: number;
  private readonly host: string;
  private readonly latencyMs: number;

  constructor(options: ScriptedRendererOptions) {
    this.host = options.host;
    this.failuresRemaining = options.failFirst ?? 0;
    this.latencyMs = options.latencyMs ?? 120;
  }

  async render(request: RenderRequest): Promise<RenderResult> {
    this.rendered.push(request.url);

    if (this.failuresRemaining > 0) {
      this.failuresRemaining--;
      return {
        html: null, status: null, finalUrl: request.url, headers: {},
        timingMs: this.latencyMs, consoleErrors: [], error: 'TimeoutError: navigation timed out',
      };
    }

    const path = new URL(request.url).pathname;
    const page = SPA_PAGES.find((candidate) => candidate.path === path);
    if (!page || page.rendered === '') {
      return {
        html: null, status: 200, finalUrl: request.url, headers: {},
        timingMs: this.latencyMs, consoleErrors: [], error: 'No scripted render for this URL',
      };
    }

    return {
      html: page.rendered.replaceAll('HOST', this.host),
      status: 200,
      finalUrl: request.url,
      headers: { 'content-type': 'text/html' },
      timingMs: this.latencyMs,
      consoleErrors: [],
      error: null,
    };
  }

  stats(): PoolStats | null {
    return null;
  }

  async close(): Promise<void> {}
}
