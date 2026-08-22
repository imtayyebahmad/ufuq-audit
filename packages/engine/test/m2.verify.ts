/**
 * M2 exit criterion: crawls a live site end-to-end, politely, resumably.
 *
 * Runs against the local fixture server on an ephemeral port — no external
 * network, deterministic results, and every planted defect has a known
 * expected outcome.
 *
 *   node --experimental-strip-types packages/engine/test/m2.verify.ts
 */
import {
  Crawler,
  fetchUrl,
  Frontier,
  HostRateLimiter,
  InMemoryCrawlStore,
  SITEMAP_DEPTH,
  extractBaseHref,
  extractCanonical,
  extractLinks,
  extractMetaRobots,
  isIndexable,
  parseRobotsTxt,
  urlHash,
} from '../src/index.ts';
import { startFixtureServer } from './fixture/server.ts';
import { FIXTURE_PAGES } from './fixture/site.ts';

let failures = 0;
function assert(name: string, cond: boolean, detail = '') {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failures++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = Object.is(actual, expected);
  assert(name, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const server = await startFixtureServer();
const ORIGIN = server.origin;
console.log(`\nFixture site on ${ORIGIN} (${FIXTURE_PAGES.length} declared pages)`);

try {
  // =========================================================================
  console.log('\n[1] fetcher — status codes and bodies');
  const home = await fetchUrl(`${ORIGIN}/`);
  eq('200 on homepage', home.status, 200);
  assert('body captured', (home.body?.length ?? 0) > 500);
  assert('content-type recorded', home.contentType?.startsWith('text/html') === true);
  assert('timing recorded', home.timingMs >= 0);
  eq('no redirects', home.redirectChain.length, 0);
  eq('no error', home.error, null);

  const notFound = await fetchUrl(`${ORIGIN}/status/404`);
  eq('404 surfaced', notFound.status, 404);
  eq('4xx is not retried', notFound.attempts, 1);

  const serverError = await fetchUrl(`${ORIGIN}/status/500`, { maxRetries: 2, retryBaseMs: 1 });
  eq('500 surfaced', serverError.status, 500);
  eq('5xx retried to exhaustion', serverError.attempts, 3);

  console.log('\n[2] fetcher — redirects recorded, not collapsed');
  const chain = await fetchUrl(`${ORIGIN}/redirect/chain-1`);
  eq('chain resolves to final 200', chain.status, 200);
  eq('three hops recorded', chain.redirectChain.length, 3);
  eq('final URL is the destination', chain.finalUrl, `${ORIGIN}/good/about`);
  eq('status chain preserved', chain.statusChain.join(','), '301,301,301,200');

  const temporary = await fetchUrl(`${ORIGIN}/redirect/temporary`);
  eq('302 recorded as such', temporary.redirectChain[0]?.status, 302);

  const loop = await fetchUrl(`${ORIGIN}/redirect/loop-1`);
  assert('loop detected, not hung', loop.isRedirectLoop === true);
  assert('loop did not exhaust maxRedirects', loop.redirectChain.length <= 3, `${loop.redirectChain.length} hops`);

  console.log('\n[3] fetcher — body gating');
  const image = await fetchUrl(`${ORIGIN}/img/hero.png`);
  eq('non-HTML body skipped', image.bodySkippedReason, 'NON_HTML');
  eq('non-HTML body is null', image.body, null);
  assert('bytes still counted', image.bytes > 0);

  const tiny = await fetchUrl(`${ORIGIN}/`, { maxBytes: 10 });
  eq('oversize body skipped', tiny.bodySkippedReason, 'TOO_LARGE');

  const dead = await fetchUrl('http://127.0.0.1:1/nope', { maxRetries: 0, timeoutMs: 500 });
  assert('transport error returned, never thrown', dead.error !== null);
  eq('no status on transport failure', dead.status, null);

  // =========================================================================
  console.log('\n[4] extractors');
  const html = home.body ?? '';
  const links = extractLinks(html);
  assert('homepage links extracted', links.length >= 20, `${links.length}`);
  assert('anchor text captured', links.every((l) => l.anchorText.length > 0));
  eq('base href defaults to document URL', extractBaseHref(html, `${ORIGIN}/`), `${ORIGIN}/`);
  eq('explicit base href honoured', extractBaseHref('<base href="/sub/">', `${ORIGIN}/a/b`), `${ORIGIN}/sub/`);
  eq('canonical extracted', extractCanonical(html), `${ORIGIN}/`);

  const noindexPage = await fetchUrl(`${ORIGIN}/broken/noindex`);
  eq('meta robots extracted', extractMetaRobots(noindexPage.body ?? ''), 'noindex, follow');
  eq('noindex via meta detected', isIndexable('noindex, follow', null).reason, 'NOINDEX_META');
  eq('noindex via header detected', isIndexable(null, 'noindex').reason, 'X_ROBOTS');
  assert('clean page is indexable', isIndexable('index, follow', null).indexable);
  eq('reversed attribute order still parsed', extractMetaRobots('<meta content="noindex" name="robots">'), 'noindex');

  const headerNoindex = await fetchUrl(`${ORIGIN}/broken/noindex-header`);
  eq('X-Robots-Tag header surfaced', headerNoindex.headers['x-robots-tag'], 'noindex');

  // =========================================================================
  console.log('\n[5] frontier admission');
  const robots = parseRobotsTxt((await (await fetch(`${ORIGIN}/robots.txt`)).text()));
  const frontier = new Frontier({
    origin: ORIGIN,
    maxDepth: 3,
    maxPages: 100,
    robots,
    userAgent: 'UfuqAuditBot/1.0',
    excludePatterns: ['/deep/*'],
  });

  eq('same-site admitted', frontier.admit('/good/about', ORIGIN, 1, 0).admitted, true);
  eq('off-site rejected', frontier.admit('https://external.example/x', ORIGIN, 1, 0).reason, 'OFF_SITE');
  eq('mailto rejected', frontier.admit('mailto:a@b.c', ORIGIN, 1, 0).reason, 'NON_CRAWLABLE');
  eq('too deep rejected', frontier.admit('/x', ORIGIN, 9, 0).reason, 'TOO_DEEP');
  eq('exclude pattern honoured', frontier.admit('/deep/1', ORIGIN, 1, 0).reason, 'EXCLUDED');
  eq('page limit honoured', frontier.admit('/y', ORIGIN, 1, 100).reason, 'PAGE_LIMIT');
  const blocked = frontier.admit('/blocked/secret', ORIGIN, 1, 0);
  eq('robots-blocked reported', blocked.reason, 'BLOCKED_BY_ROBOTS');
  assert('robots-blocked URL still returned for persistence', blocked.url !== null);
  assert('rejection reasons tallied', Object.keys(frontier.stats()).length >= 5);

  const includeOnly = new Frontier({ origin: ORIGIN, maxDepth: 5, maxPages: 100, includePatterns: ['/good/*'] });
  eq('include pattern admits match', includeOnly.admit('/good/about', ORIGIN, 1, 0).admitted, true);
  eq('include pattern rejects non-match', includeOnly.admit('/other', ORIGIN, 1, 0).reason, 'NOT_INCLUDED');

  // =========================================================================
  console.log('\n[6] rate limiter');
  let clock = 0;
  const slept: number[] = [];
  const limiter = new HostRateLimiter(500, 2, async (ms) => { slept.push(ms); clock += ms; }, () => clock);
  await limiter.acquire('a.com');
  limiter.release('a.com');
  await limiter.acquire('a.com');
  limiter.release('a.com');
  assert('inter-request delay enforced', slept.length === 1 && slept[0] === 500, JSON.stringify(slept));
  await limiter.acquire('b.com');
  limiter.release('b.com');
  eq('other hosts unaffected', slept.length, 1);

  // =========================================================================
  console.log('\n[7] full crawl of the fixture site');
  server.requests.length = 0;
  const store = new InMemoryCrawlStore();
  const progressEvents: number[] = [];
  const crawler = new Crawler(
    {
      startUrl: `${ORIGIN}/`,
      maxPages: 100,
      maxDepth: 5,
      concurrency: 4,
      minDelayMs: 0,
      userAgent: 'UfuqAuditBot/1.0',
      fetchOptions: { maxRetries: 0 },
      onProgress: (p) => progressEvents.push(p.fetched),
    },
    store,
  );
  const summary = await crawler.run();

  console.log(`        discovered=${summary.discovered} fetched=${summary.fetched} errors=${summary.errors} blocked=${summary.blocked}`);
  console.log(`        sitemap: ${summary.sitemapUrlCount} URLs from ${summary.sitemapUrls.length} document(s)`);
  console.log(`        rejections: ${JSON.stringify(summary.rejections)}`);
  console.log(`        stopped: ${summary.stoppedReason} in ${summary.durationMs}ms`);

  eq('crawl completed naturally', summary.stoppedReason, 'COMPLETE');
  assert('robots.txt parsed', summary.robotsPolicy === 'PARSE');
  assert('sitemap discovered and walked', summary.sitemapUrlCount > 10, `${summary.sitemapUrlCount}`);
  assert('every linked page fetched', summary.fetched >= 28, `${summary.fetched}`);
  eq('no fetch errors on a healthy server', summary.errors, 0);
  assert('progress reported', progressEvents.length === summary.fetched);
  assert('bytes tracked', summary.bytesFetched > 10_000);

  const rows = await store.all();
  const byUrl = new Map(rows.map((r) => [r.url, r]));

  console.log('\n[8] crawl correctness');
  assert('robots-blocked URL never requested', !server.requests.includes('/blocked/secret'));
  eq('robots-blocked URL persisted for reporting', byUrl.get(`${ORIGIN}/blocked/secret`)?.status, 'BLOCKED_BY_ROBOTS');
  eq('404 recorded', byUrl.get(`${ORIGIN}/status/404`)?.httpStatus, 404);
  eq('500 recorded', byUrl.get(`${ORIGIN}/status/500`)?.httpStatus, 500);
  eq('redirect chain persisted', byUrl.get(`${ORIGIN}/redirect/chain-1`)?.redirectChain?.length, 3);
  eq('redirect target persisted', byUrl.get(`${ORIGIN}/redirect/chain-1`)?.redirectTarget, `${ORIGIN}/good/about`);
  assert('redirect loop flagged', byUrl.get(`${ORIGIN}/redirect/loop-1`)?.errorMessage === 'Redirect loop');

  eq('homepage at depth 0', byUrl.get(`${ORIGIN}/`)?.depth, 0);
  eq('linked page at depth 1', byUrl.get(`${ORIGIN}/good/about`)?.depth, 1);
  eq('second-level page at depth 2', byUrl.get(`${ORIGIN}/good/contact`)?.depth, 2);
  eq('deep page reaches depth 4', byUrl.get(`${ORIGIN}/deep/4`)?.depth, 4);

  const orphan = byUrl.get(`${ORIGIN}/broken/noindex-header`);
  assert('unlinked page found via sitemap', orphan !== undefined);
  eq('orphan discovery source is SITEMAP', orphan?.discoverySource, 'SITEMAP');
  eq('orphan has no click path', orphan?.depth, SITEMAP_DEPTH);
  // Derived from the fixture, not hardcoded: adding an orphan page to the
  // fixture should not require editing this assertion.
  const declaredOrphans = FIXTURE_PAGES.filter((p) => p.orphan).length;
  eq('orphan count matches the fixture', rows.filter((r) => r.depth === SITEMAP_DEPTH).length, declaredOrphans);
  assert('fixture actually declares orphans', declaredOrphans > 0, `${declaredOrphans}`);
  eq('linked page discovery source', byUrl.get(`${ORIGIN}/good/contact`)?.discoverySource, 'INTERNAL_LINK');
  eq('seed discovery source', byUrl.get(`${ORIGIN}/`)?.discoverySource, 'SEED');
  assert('link provenance recorded', byUrl.get(`${ORIGIN}/good/contact`)?.discoveredFromHash === urlHash(`${ORIGIN}/good/about`));

  const duplicates = server.requests.filter((p) => p === '/good/contact').length;
  assert('frontier dedupe: each page crawled once', duplicates === 1, `/good/contact requested ${duplicates}x`);
  // /good/about terminates two redirect chains, so following those chains
  // re-requests it. That is correct: the dedupe guarantee is one frontier row
  // per URL, not one HTTP request per URL.
  eq('redirect destination has one frontier row',
     rows.filter((r) => r.url === `${ORIGIN}/good/about`).length, 1);

  console.log('\n[9] page limit and cancellation');
  const cappedStore = new InMemoryCrawlStore();
  const capped = await new Crawler(
    { startUrl: `${ORIGIN}/`, maxPages: 5, minDelayMs: 0, useSitemap: false, fetchOptions: { maxRetries: 0 } },
    cappedStore,
  ).run();
  eq('stops at the page limit', capped.stoppedReason, 'PAGE_LIMIT');
  assert('does not overshoot the limit', capped.fetched <= 5, `${capped.fetched}`);

  const cancelStore = new InMemoryCrawlStore();
  let ticks = 0;
  const cancelled = await new Crawler(
    {
      startUrl: `${ORIGIN}/`,
      maxPages: 100,
      minDelayMs: 0,
      useSitemap: false,
      fetchOptions: { maxRetries: 0 },
      shouldStop: () => ++ticks > 2,
    },
    cancelStore,
  ).run();
  eq('cancellation is cooperative', cancelled.stoppedReason, 'CANCELLED');
  assert('cancelled mid-crawl, not at the end', cancelled.fetched < 28, `${cancelled.fetched}`);

  console.log('');
  console.log('[10] resumability after a simulated crash');
  const sharedStore = new InMemoryCrawlStore();
  let tick = 0;
  const firstRun = await new Crawler(
    {
      startUrl: `${ORIGIN}/`,
      maxPages: 100,
      minDelayMs: 0,
      concurrency: 2,
      useSitemap: false,
      fetchOptions: { maxRetries: 0 },
      // Interrupt mid-crawl so PENDING work remains — what a real worker crash
      // looks like. Capping maxPages instead drains the frontier cleanly and
      // proves nothing about resumption.
      shouldStop: () => ++tick > 3,
    },
    sharedStore,
  ).run();
  const afterFirst = await sharedStore.counts();
  console.log(`        run 1: fetched=${firstRun.fetched} pending=${afterFirst.pending}`);
  eq('interrupted run stopped early', firstRun.stoppedReason, 'CANCELLED');
  assert('frontier still holds work', afterFirst.pending > 0, `${afterFirst.pending} pending`);

  // Simulate the worker dying mid-fetch: rows stranded IN_PROGRESS.
  const claimed = await sharedStore.claim(3);
  eq('rows left IN_PROGRESS by the "crash"', claimed.length, 3);
  eq('store reports them in-flight', (await sharedStore.counts()).inProgress, 3);

  server.requests.length = 0;
  const secondRun = await new Crawler(
    { startUrl: `${ORIGIN}/`, maxPages: 100, minDelayMs: 0, useSitemap: false, fetchOptions: { maxRetries: 0 } },
    sharedStore,
  ).run();
  const afterSecond = await sharedStore.counts();
  console.log(`        run 2: resumed=${secondRun.resumed} fetched=${afterSecond.fetched} pending=${afterSecond.pending}`);

  assert('second run detected a resume', secondRun.resumed === true);
  eq('stale IN_PROGRESS rows reclaimed', afterSecond.inProgress, 0);
  eq('frontier drained', afterSecond.pending, 0);
  eq('resumed run ran to completion', secondRun.stoppedReason, 'COMPLETE');
  assert('resumed run made progress', afterSecond.fetched > firstRun.fetched, `${afterSecond.fetched} vs ${firstRun.fetched}`);
  eq('already-fetched pages not re-requested', server.requests.filter((p) => p === '/').length, 0);


  console.log('\n[11] robots policy gates the whole crawl');
  const blockAllStore = new InMemoryCrawlStore();
  const blockAll = await new Crawler(
    {
      startUrl: `${ORIGIN}/`,
      minDelayMs: 0,
      // Fixture blocks GPTBot entirely; crawling as GPTBot must fetch nothing.
      userAgent: 'GPTBot',
      fetchOptions: { maxRetries: 0 },
    },
    blockAllStore,
  ).run();
  eq('site-wide disallow yields zero fetches', blockAll.fetched, 0);
} finally {
  await server.close();
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
