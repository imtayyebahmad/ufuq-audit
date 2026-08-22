/**
 * M7 exit criterion: JS-rendered SPA crawls correctly.
 *
 * The escalation heuristic, the bounded pool, and the crawler integration are
 * all verified here. The PlaywrightRenderer adapter itself is not — Playwright
 * and its browser binaries are not installed in this repository — so the
 * `Renderer` port is where the tested surface ends.
 *
 *   node --experimental-strip-types packages/engine/test/m7.verify.ts
 */
import {
  BrowserPool,
  Crawler,
  ESCALATION_THRESHOLD,
  InMemoryCrawlStore,
  NullRenderer,
  ResourceExhaustedError,
  analyseRenderSignals,
  decideEscalation,
  extractPages,
  type RenderPolicy,
} from '../src/index.ts';
import { startFixtureServer } from './fixture/server.ts';
import { ScriptedRenderer, startSpaFixtureServer } from './fixture/spa-server.ts';

let failures = 0;
function assert(name: string, cond: boolean, detail = '') {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failures++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = Object.is(actual, expected);
  assert(name, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const ON: RenderPolicy = { mode: 'auto', planAllows: true, maxRenderedPages: 50 };

// ===========================================================================
console.log('\n[1] Escalation signals');
{
  const shell = analyseRenderSignals(
    '<html><head><title>App</title><script src="/a.js"></script></head><body><div id="root"></div>' +
      '<noscript>You need to enable JavaScript to run this app.</noscript></body></html>',
  );
  assert('empty body detected', shell.signals.includes('EMPTY_BODY'));
  assert('SPA root marker detected', shell.signals.includes('SPA_ROOT_MARKER'));
  assert('noscript warning detected', shell.signals.includes('NOSCRIPT_WARNING'));
  assert('no links with scripts detected', shell.signals.includes('NO_LINKS_WITH_SCRIPTS'));
  assert('score clears the threshold', shell.score >= ESCALATION_THRESHOLD, `${shell.score}`);

  const article = analyseRenderSignals(
    `<html><head><title>Real page</title></head><body><h1>Heading</h1><p>${'word '.repeat(400)}</p>` +
      '<a href="/a">A</a><a href="/b">B</a></body></html>',
  );
  eq('a complete page raises no signals', article.signals.length, 0);
  assert('word count measured', article.wordCount > 300, `${article.wordCount}`);
  assert('anchors counted', article.anchorCount === 2);
  assert('title detected', article.hasTitle);
}

{
  const next = analyseRenderSignals(
    '<html><head><title>T</title></head><body><div id="__next"></div>' +
      '<script id="__NEXT_DATA__" type="application/json">{"props":{}}</script></body></html>',
  );
  assert('hydration payload detected', next.signals.includes('HYDRATION_PAYLOAD'));
  const angular = analyseRenderSignals('<html><body><app-root ng-version="17.0.0"></app-root><script src="/m.js"></script></body></html>');
  assert('Angular root detected', angular.signals.includes('SPA_ROOT_MARKER'));
  const scriptHeavy = analyseRenderSignals(`<html><body><p>short</p><script>${'x'.repeat(5000)}</script></body></html>`);
  assert('script-heavy page detected', scriptHeavy.signals.includes('HIGH_SCRIPT_RATIO'), JSON.stringify(scriptHeavy.signals));
  assert('script ratio computed', scriptHeavy.scriptRatio > 0.5, `${scriptHeavy.scriptRatio}`);
}

console.log('\n[2] Escalation policy gates');
{
  const shell = '<html><head><script src="/a.js"></script></head><body><div id="root"></div></body></html>';
  const base = { html: shell, contentType: 'text/html', httpStatus: 200, renderedSoFar: 0 };

  eq('off means never', decideEscalation(base, { ...ON, mode: 'off' }).declinedBy, 'POLICY_OFF');
  eq('plan gate respected', decideEscalation(base, { ...ON, planAllows: false }).declinedBy, 'PLAN');
  eq('budget respected', decideEscalation({ ...base, renderedSoFar: 50 }, ON).declinedBy, 'BUDGET');
  eq('non-200 never escalates', decideEscalation({ ...base, httpStatus: 404 }, ON).declinedBy, 'NOT_HTML');
  eq('no HTML never escalates', decideEscalation({ ...base, html: null }, ON).declinedBy, 'NOT_HTML');
  assert('a shell escalates under auto', decideEscalation(base, ON).escalate);
  assert('reason names the signals', (decideEscalation(base, ON).reason ?? '').includes('SPA_ROOT_MARKER'));

  const complete = {
    html: `<html><head><title>t</title></head><body><p>${'word '.repeat(400)}</p><a href="/x">x</a></body></html>`,
    contentType: 'text/html', httpStatus: 200, renderedSoFar: 0,
  };
  eq('complete content declines', decideEscalation(complete, ON).declinedBy, 'CONTENT_LOOKS_COMPLETE');
  assert('always mode overrides the heuristic', decideEscalation(complete, { ...ON, mode: 'always' }).escalate);
  // Policy gates must be cheap: no content analysis when rendering is off.
  eq('declined-by-policy does no content work', decideEscalation(base, { ...ON, mode: 'off' }).signals.score, 0);
}

console.log('\n[3] Bounded browser pool');
{
  let created = 0;
  let destroyed = 0;
  const pool = new BrowserPool<{ id: number }>({
    create: async () => ({ id: ++created }),
    destroy: async () => { destroyed++; },
    maxContexts: 2,
    maxUsesPerContext: 3,
    idleTimeoutMs: 0,
  });

  const a = await pool.acquire();
  const b = await pool.acquire();
  eq('creates up to the limit', created, 2);
  eq('both in use', pool.stats().inUse, 2);

  // Third acquire must wait rather than creating a third context.
  let third: { id: number } | null = null;
  const pending = pool.acquire().then((r) => { third = r; });
  await new Promise((r) => setImmediate(r));
  eq('does not exceed maxContexts', created, 2);
  assert('the third acquire is queued', pool.stats().queued === 1);

  await pool.release(a);
  await pending;
  assert('a released context is handed to the waiter', third !== null);
  eq('still only two contexts', created, 2);

  await pool.release(third!);
  await pool.release(b);
  eq('nothing destroyed yet', destroyed, 0);

  // Recycling: the same context retires once it hits maxUsesPerContext.
  const one = await pool.acquire();
  await pool.release(one);
  const two = await pool.acquire();
  await pool.release(two);
  assert('contexts are recycled after N uses', pool.stats().recycled >= 1, JSON.stringify(pool.stats()));
  assert('recycling destroys the old context', destroyed >= 1, `${destroyed}`);

  await pool.close();
  eq('close destroys everything', pool.stats().inUse + pool.stats().idle, 0);
}

{
  // A context that threw must not be handed to the next URL.
  let destroyed = 0;
  const pool = new BrowserPool<{ id: number }>({
    create: async () => ({ id: 1 }),
    destroy: async () => { destroyed++; },
    maxContexts: 1,
    idleTimeoutMs: 0,
  });
  let threw = false;
  try {
    await pool.use(async () => { throw new Error('navigation crashed'); });
  } catch {
    threw = true;
  }
  assert('use() propagates the error', threw);
  eq('a broken context is destroyed, not reused', destroyed, 1);
  eq('pool is empty afterwards', pool.size, 0);
  await pool.close();
}

{
  // Saturation must fail fast, not hang the crawl behind a wedged context.
  const pool = new BrowserPool<{ id: number }>({
    create: async () => ({ id: 1 }),
    destroy: async () => undefined,
    maxContexts: 1,
    acquireTimeoutMs: 20,
    idleTimeoutMs: 0,
  });
  await pool.acquire();
  let error: unknown = null;
  try { await pool.acquire(); } catch (err) { error = err; }
  assert('saturated acquire times out', error instanceof ResourceExhaustedError, String(error));
  eq('timeout counted', pool.stats().timeouts, 1);
  await pool.close();
}

{
  // Idle eviction, on an injected clock.
  let clock = 0;
  let destroyed = 0;
  const pool = new BrowserPool<{ id: number }>({
    create: async () => ({ id: 1 }),
    destroy: async () => { destroyed++; },
    maxContexts: 2,
    idleTimeoutMs: 1000,
    now: () => clock,
  });
  const r = await pool.acquire();
  await pool.release(r);
  eq('idle context retained', pool.stats().idle, 1);
  clock = 2000;
  await pool.acquire();
  eq('stale idle context evicted', destroyed, 1);
  await pool.close();
}

// ===========================================================================
const spa = await startSpaFixtureServer();

try {
  console.log('\n[4] SPA crawl without a renderer');
  {
    const store = new InMemoryCrawlStore();
    const crawler = new Crawler(
      { startUrl: `${spa.origin}/`, maxPages: 50, minDelayMs: 0, useSitemap: false, fetchOptions: { maxRetries: 0 } },
      store,
    );
    const summary = await crawler.run();
    const pages = extractPages(crawler.crawledPages, spa.origin);

    console.log(`        fetched=${summary.fetched} rendered=${summary.pagesRendered}`);
    eq('only the shell is reachable', summary.fetched, 1);
    eq('nothing rendered', summary.pagesRendered, 0);
    eq('rendering declined by policy', summary.renderDeclines['POLICY_OFF'], 1);
    eq('shell yields almost no content', pages[0]?.record.wordCount ?? 999, 0);
    eq('page marked STATIC', pages[0]?.record.renderMode, 'STATIC');
    assert('client-side routes never discovered', summary.discovered === 1, `${summary.discovered}`);
  }

  console.log('\n[5] SPA crawl with rendering enabled');
  {
    const store = new InMemoryCrawlStore();
    const renderer = new ScriptedRenderer({ host: `127.0.0.1:${spa.port}` });
    const crawler = new Crawler(
      {
        startUrl: `${spa.origin}/`, maxPages: 50, minDelayMs: 0, useSitemap: false,
        fetchOptions: { maxRetries: 0 }, renderer,
      },
      store,
    );
    const summary = await crawler.run();
    const pages = extractPages(crawler.crawledPages, spa.origin);
    const byPath = new Map(pages.map((p) => [new URL(p.record.url).pathname, p]));

    console.log(`        fetched=${summary.fetched} rendered=${summary.pagesRendered} declines=${JSON.stringify(summary.renderDeclines)}`);

    assert('the client-side routes were discovered', summary.fetched >= 4, `${summary.fetched}`);
    assert('every SPA page was rendered', summary.pagesRendered >= 4, `${summary.pagesRendered}`);
    eq('no render failures', summary.renderFailures, 0);

    // The whole point: these URLs exist only in the hydrated DOM.
    assert('router link followed', byPath.has('/products'));
    assert('nested router link followed', byPath.has('/products/alpha'));
    assert('second-level link followed', byPath.has('/about'));

    const home = byPath.get('/')!;
    eq('rendered page marked JS_RENDERED', home.record.renderMode, 'JS_RENDERED');
    assert('rendered content extracted', home.record.wordCount > 40, `${home.record.wordCount}`);
    eq('title from the rendered DOM', home.record.title, 'Ufuq SPA Fixture — Home');
    assert('meta description from the rendered DOM', (home.record.metaDescription ?? '').includes('hydrates'));
    eq('H1 from the rendered DOM', home.record.h1s[0], 'Ufuq SPA Fixture — Home');
    assert('rendered headings extracted', home.record.h2s.length >= 1);
    assert('question heading detected in rendered DOM', home.record.questionHeadings >= 1, `${home.record.questionHeadings}`);
    assert('canonical from the rendered DOM', home.record.canonicalUrl !== null);
    assert('lists counted from rendered DOM', home.record.listBlocks >= 1);
    assert('links extracted from rendered DOM', home.record.internalLinksOut >= 2, `${home.record.internalLinksOut}`);
    assert('renderer saw each page once', new Set(renderer.rendered).size === renderer.rendered.length);
  }

  console.log('\n[6] Server-rendered pages are not escalated');
  {
    const store = new InMemoryCrawlStore();
    const renderer = new ScriptedRenderer({ host: `127.0.0.1:${spa.port}` });
    const crawler = new Crawler(
      {
        startUrl: `${spa.origin}/static-page`, maxPages: 5, minDelayMs: 0, useSitemap: false,
        fetchOptions: { maxRetries: 0 }, renderer,
      },
      store,
    );
    const summary = await crawler.run();
    assert('complete content declined rendering',
      (summary.renderDeclines['CONTENT_LOOKS_COMPLETE'] ?? 0) >= 1, JSON.stringify(summary.renderDeclines));
    assert('renderer never called for that page', !renderer.rendered.some((u) => u.endsWith('/static-page')));
  }

  console.log('\n[7] Render failure degrades to static HTML');
  {
    const store = new InMemoryCrawlStore();
    const renderer = new ScriptedRenderer({ host: `127.0.0.1:${spa.port}`, failFirst: 1 });
    const crawler = new Crawler(
      {
        startUrl: `${spa.origin}/`, maxPages: 10, minDelayMs: 0, useSitemap: false,
        fetchOptions: { maxRetries: 0 }, renderer,
      },
      store,
    );
    const summary = await crawler.run();
    const pages = extractPages(crawler.crawledPages, spa.origin);
    const home = pages.find((p) => new URL(p.record.url).pathname === '/')!;

    eq('failure counted', summary.renderFailures, 1);
    eq('crawl still completed', summary.stoppedReason, 'COMPLETE');
    eq('the failed page falls back to STATIC', home.record.renderMode, 'STATIC');
    assert('the page still exists rather than being dropped', home !== undefined);

    // Worth stating plainly: on a pure SPA, a failed render at the entry point
    // costs the whole crawl, because the static shell contains no links to
    // follow. The degrade is graceful, but it is not free.
    eq('a failed entry-point render leaves nothing to discover', summary.fetched, 1);

    // The renderer itself must not be poisoned by one failure.
    const retry = await renderer.render({ url: `${spa.origin}/`, userAgent: 'ua', timeoutMs: 5000 });
    assert('the renderer recovers after a failure', retry.html !== null);
    eq('and the retry reports no error', retry.error, null);
  }

  console.log('\n[8] Render budget');
  {
    const store = new InMemoryCrawlStore();
    const renderer = new ScriptedRenderer({ host: `127.0.0.1:${spa.port}` });
    const crawler = new Crawler(
      {
        startUrl: `${spa.origin}/`, maxPages: 50, minDelayMs: 0, useSitemap: false,
        fetchOptions: { maxRetries: 0 }, renderer,
        renderPolicy: { maxRenderedPages: 2 },
      },
      store,
    );
    const summary = await crawler.run();
    eq('budget enforced', summary.pagesRendered, 2);
    assert('further escalations declined by budget',
      (summary.renderDeclines['BUDGET'] ?? 0) >= 1, JSON.stringify(summary.renderDeclines));
    assert('renderer not called beyond the budget', renderer.rendered.length === 2, `${renderer.rendered.length}`);
  }

  console.log('\n[9] Plan gating');
  {
    const store = new InMemoryCrawlStore();
    const renderer = new ScriptedRenderer({ host: `127.0.0.1:${spa.port}` });
    const crawler = new Crawler(
      {
        startUrl: `${spa.origin}/`, maxPages: 10, minDelayMs: 0, useSitemap: false,
        fetchOptions: { maxRetries: 0 }, renderer,
        // Starter tier: a renderer exists in the worker, but this plan cannot use it.
        renderPolicy: { planAllows: false },
      },
      store,
    );
    const summary = await crawler.run();
    eq('nothing rendered without the plan', summary.pagesRendered, 0);
    eq('renderer never invoked', renderer.rendered.length, 0);
    assert('decline attributed to the plan', (summary.renderDeclines['PLAN'] ?? 0) >= 1);
  }

  console.log('\n[10] NullRenderer');
  {
    const renderer = new NullRenderer();
    const result = await renderer.render({ url: 'https://x.test/', userAgent: 'ua', timeoutMs: 1000 });
    eq('returns no HTML', result.html, null);
    assert('explains itself', (result.error ?? '').includes('No renderer'));
    eq('has no pool', renderer.stats(), null);
    await renderer.close();
  }
} finally {
  await spa.close();
}

// ===========================================================================
console.log('\n[11] Static sites are unaffected by the render tier');
{
  const server = await startFixtureServer();
  try {
    const store = new InMemoryCrawlStore();
    const renderer = new ScriptedRenderer({ host: 'unused' });
    const summary = await new Crawler(
      {
        startUrl: `${server.origin}/`, maxPages: 100, minDelayMs: 0, userAgent: 'UfuqAuditBot/1.0',
        fetchOptions: { maxRetries: 0 }, renderer,
      },
      store,
    ).run();

    console.log(`        fetched=${summary.fetched} rendered=${summary.pagesRendered} declines=${JSON.stringify(summary.renderDeclines)}`);
    assert('the main fixture still crawls fully', summary.fetched >= 28, `${summary.fetched}`);
    // The thin page has almost no text but also no scripts, so it must not be
    // mistaken for a shell — a static site should cost zero browser time.
    eq('no page escalated on a script-free site', summary.pagesRendered, 0);
    eq('renderer never invoked', renderer.rendered.length, 0);
  } finally {
    await server.close();
  }
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
