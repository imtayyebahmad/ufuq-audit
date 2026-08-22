/**
 * M1 exit criterion: normalize / robots / sitemap unit-tested against
 * real-world edge cases.
 *
 *   node --experimental-strip-types packages/engine/test/m1.verify.ts
 */
import { gzipSync } from 'node:zlib';
import {
  evaluateAiCrawlers,
  discoverSitemapUrls,
  getCrawlDelay,
  isAllowed,
  isSameSite,
  matchesPattern,
  normalizeAndHash,
  normalizeUrl,
  parseLastmod,
  parseRobotsTxt,
  parseSitemap,
  pathDepth,
  productToken,
  robotsPolicyForStatus,
  urlHash,
  walkSitemaps,
} from '../src/index.ts';

let failures = 0;
function assert(name: string, cond: boolean, detail = '') {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failures++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = Object.is(actual, expected);
  assert(name, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const BASE = 'https://example.com/blog/post';

// ===========================================================================
console.log('\n[1] normalizeUrl — scheme, host, port, fragment');
eq('lowercases scheme and host', normalizeUrl('HTTPS://Example.COM/Path'), 'https://example.com/Path');
eq('keeps path case (paths are case-sensitive)', normalizeUrl('https://example.com/CaseSensitive'), 'https://example.com/CaseSensitive');
eq('strips default https port', normalizeUrl('https://example.com:443/a'), 'https://example.com/a');
eq('strips default http port', normalizeUrl('http://example.com:80/a'), 'http://example.com/a');
eq('keeps non-default port', normalizeUrl('https://example.com:8443/a'), 'https://example.com:8443/a');
eq('drops fragment', normalizeUrl('https://example.com/a#section'), 'https://example.com/a');
eq('empty path becomes /', normalizeUrl('https://example.com'), 'https://example.com/');
eq('resolves dot segments', normalizeUrl('https://example.com/a/b/../c'), 'https://example.com/a/c');
eq('punycodes IDN host', normalizeUrl('https://exämple.com/a'), 'https://xn--exmple-cua.com/a');

console.log('\n[2] normalizeUrl — non-crawlable input');
for (const bad of ['mailto:a@b.com', 'tel:+15551234', 'javascript:void(0)', 'data:text/html,x', 'ftp://x.com/a', '#anchor', '', '   ', 'not a url']) {
  eq(`rejects ${JSON.stringify(bad.slice(0, 22))}`, normalizeUrl(bad), null);
}

console.log('\n[3] normalizeUrl — relative resolution');
eq('relative path', normalizeUrl('../other', BASE), 'https://example.com/other');
eq('root-relative', normalizeUrl('/x/y', BASE), 'https://example.com/x/y');
eq('protocol-relative', normalizeUrl('//cdn.example.com/a', BASE), 'https://cdn.example.com/a');
eq('query-only href', normalizeUrl('?page=2', BASE), 'https://example.com/blog/post?page=2');
eq('bare filename', normalizeUrl('sibling.html', BASE), 'https://example.com/blog/sibling.html');

console.log('\n[4] normalizeUrl — tracking params and ordering');
eq('strips utm_*', normalizeUrl('https://example.com/a?utm_source=x&utm_medium=y'), 'https://example.com/a');
eq('strips gclid/fbclid', normalizeUrl('https://example.com/a?gclid=1&fbclid=2'), 'https://example.com/a');
eq('keeps real params', normalizeUrl('https://example.com/a?id=7&utm_source=x'), 'https://example.com/a?id=7');
eq('sorts params', normalizeUrl('https://example.com/a?b=2&a=1'), 'https://example.com/a?a=1&b=2');
eq('param order is irrelevant to identity',
  normalizeUrl('https://example.com/a?b=2&a=1'), normalizeUrl('https://example.com/a?a=1&b=2'));
eq('extraStripParams honoured',
  normalizeUrl('https://example.com/a?sessionid=9&x=1', undefined, { extraStripParams: ['sessionid'] }),
  'https://example.com/a?x=1');
eq('stripQuery drops everything', normalizeUrl('https://example.com/a?x=1', undefined, { stripQuery: true }), 'https://example.com/a');
eq('preserves duplicate keys', normalizeUrl('https://example.com/a?t=1&t=2'), 'https://example.com/a?t=1&t=2');

console.log('\n[5] normalizeUrl — trailing slash policy');
eq('preserve is the default (with slash)', normalizeUrl('https://example.com/a/'), 'https://example.com/a/');
eq('preserve is the default (without)', normalizeUrl('https://example.com/a'), 'https://example.com/a');
eq('strip mode', normalizeUrl('https://example.com/a/', undefined, { trailingSlash: 'strip' }), 'https://example.com/a');
eq('add mode', normalizeUrl('https://example.com/a', undefined, { trailingSlash: 'add' }), 'https://example.com/a/');
eq('add mode leaves files alone', normalizeUrl('https://example.com/report.pdf', undefined, { trailingSlash: 'add' }), 'https://example.com/report.pdf');
eq('root is never stripped', normalizeUrl('https://example.com/', undefined, { trailingSlash: 'strip' }), 'https://example.com/');

console.log('\n[6] normalizeUrl — conservative by design');
// A false merge is worse than a duplicate fetch: these MUST stay distinct.
assert('does not collapse duplicate slashes', normalizeUrl('https://example.com/a//b') !== normalizeUrl('https://example.com/a/b'));
assert('does not rewrite /index.html to /', normalizeUrl('https://example.com/index.html') !== normalizeUrl('https://example.com/'));
assert('http and https stay distinct', normalizeUrl('http://example.com/a') !== normalizeUrl('https://example.com/a'));
assert('www and apex stay distinct as URLs', normalizeUrl('https://www.example.com/a') !== normalizeUrl('https://example.com/a'));
eq('uppercases percent-encoding', normalizeUrl('https://example.com/a%2fb'), 'https://example.com/a%2Fb');

console.log('\n[7] urlHash — dedupe equivalence');
const h1 = normalizeAndHash('https://Example.com/a?utm_source=x&b=2&a=1#frag');
const h2 = normalizeAndHash('https://example.com/a?a=1&b=2');
assert('equivalent URLs share a hash', h1?.hash === h2?.hash, `${h1?.hash?.slice(0, 12)} vs ${h2?.hash?.slice(0, 12)}`);
assert('distinct URLs do not collide', urlHash('https://example.com/a') !== urlHash('https://example.com/b'));
eq('hash is sha256 hex (64 chars)', urlHash('https://example.com/').length, 64);
eq('non-crawlable returns null', normalizeAndHash('mailto:x@y.com'), null);

console.log('\n[8] isSameSite / pathDepth');
assert('same host', isSameSite('https://example.com/a', 'https://example.com/b'));
assert('www vs apex are same site', isSameSite('https://www.example.com/a', 'https://example.com/b'));
assert('different host', !isSameSite('https://example.com/a', 'https://other.com/b'));
assert('subdomain excluded by default', !isSameSite('https://blog.example.com/a', 'https://example.com/b'));
assert('subdomain included on request', isSameSite('https://blog.example.com/a', 'https://example.com/b', { includeSubdomains: true }));
eq('root depth 0', pathDepth('https://example.com/'), 0);
eq('one segment', pathDepth('https://example.com/a'), 1);
eq('trailing slash does not add depth', pathDepth('https://example.com/a/b/'), 2);

// ===========================================================================
console.log('\n[9] robots.txt parsing');
const ROBOTS = `# comment line
User-agent: *
Disallow: /admin/
Disallow: /tmp/
Allow: /admin/public/
Crawl-delay: 2

User-agent: GPTBot
User-agent: CCBot
Disallow: /

User-agent: Googlebot
Disallow:

Sitemap: https://example.com/sitemap.xml
Sitemap: https://example.com/news-sitemap.xml
Host: example.com
`;
const robots = parseRobotsTxt(ROBOTS);
eq('three groups parsed', robots.groups.length, 3);
eq('two sitemaps', robots.sitemaps.length, 2);
eq('host captured', robots.host, 'example.com');
eq('not empty', robots.isEmpty, false);
eq('no parse errors', robots.errors.length, 0);
assert('consecutive user-agents share a group', robots.groups[1]?.userAgents.join(',') === 'gptbot,ccbot');
eq('crawl-delay parsed', getCrawlDelay(robots, 'SomeBot'), 2);
eq('empty Disallow yields no rules', robots.groups[2]?.rules.length, 0);

console.log('\n[10] robots.txt matching (RFC 9309)');
eq('product token extracted', productToken('UfuqAuditBot/1.0 (+https://ufuqaudit.com/bot)'), 'ufuqauditbot');
assert('wildcard group applies to unknown bots', !isAllowed(robots, 'RandomBot', 'https://example.com/admin/secret'));
assert('allowed outside disallow', isAllowed(robots, 'RandomBot', 'https://example.com/public/page'));
assert('longer Allow beats shorter Disallow', isAllowed(robots, 'RandomBot', 'https://example.com/admin/public/x'));
assert('specific group fully replaces * (GPTBot blocked)', !isAllowed(robots, 'GPTBot', 'https://example.com/anything'));
assert('CCBot shares the GPTBot group', !isAllowed(robots, 'CCBot', 'https://example.com/anything'));
assert('empty Disallow means allow all', isAllowed(robots, 'Googlebot', 'https://example.com/admin/secret'));
assert('user-agent match is case-insensitive', !isAllowed(robots, 'gptbot/2.0', 'https://example.com/x'));

const WILDCARDS = parseRobotsTxt(`User-agent: *
Disallow: /*.gif$
Disallow: /private*/
Disallow: /*?sort=
Allow: /private-ok/
`);
assert('$ anchors the end', !isAllowed(WILDCARDS, 'X', 'https://example.com/photo.gif'));
assert('$ does not match mid-path', isAllowed(WILDCARDS, 'X', 'https://example.com/photo.gif.html'));
assert('* matches within a segment', !isAllowed(WILDCARDS, 'X', 'https://example.com/private1/page'));
assert('pattern matches the query string too', !isAllowed(WILDCARDS, 'X', 'https://example.com/list?sort=asc'));
assert('longer Allow wins over shorter Disallow', isAllowed(WILDCARDS, 'X', 'https://example.com/private-ok/page'));
assert('matchesPattern is exported and anchored at start', matchesPattern('/a', '/ab') && !matchesPattern('/b', '/ab'));

const NO_GROUPS = parseRobotsTxt('# nothing but a comment\n');
assert('empty robots allows everything', isAllowed(NO_GROUPS, 'X', 'https://example.com/anything'));
eq('empty robots flagged', NO_GROUPS.isEmpty, true);

const MALFORMED = parseRobotsTxt('Disallow: /orphan\nthis line has no colon\nUser-agent:\n');
assert('malformed lines recorded', MALFORMED.errors.length >= 3, `${MALFORMED.errors.length} errors`);

eq('200 -> parse', robotsPolicyForStatus(200), 'PARSE');
eq('404 -> allow all', robotsPolicyForStatus(404), 'ALLOW_ALL');
eq('503 -> disallow all', robotsPolicyForStatus(503), 'DISALLOW_ALL');
eq('network failure -> disallow all', robotsPolicyForStatus(null), 'DISALLOW_ALL');

console.log('\n[11] AI crawler evaluation (GEO module)');
const verdicts = evaluateAiCrawlers(robots);
const gptbot = verdicts.find((v) => v.token === 'GPTBot');
const claude = verdicts.find((v) => v.token === 'ClaudeBot');
assert('GPTBot reported blocked', gptbot?.allowed === false);
assert('GPTBot block is explicit', gptbot?.explicit === true);
assert('ClaudeBot allowed (falls back to *)', claude?.allowed === true);
assert('ClaudeBot not explicitly named', claude?.explicit === false);
assert('registry covers 20 bots', verdicts.length === 20, `${verdicts.length}`);
const withIssue = verdicts.filter((v) => v.issueKey);
assert('5 bots map to geo.crawler.* checks', withIssue.length === 5, withIssue.map((v) => v.token).join(', '));
assert('issue keys match the seeded catalog', withIssue.every((v) => v.issueKey!.startsWith('geo.crawler.')));

const BLOCK_ALL = parseRobotsTxt('User-agent: *\nDisallow: /\n');
assert('site-wide disallow blocks every AI bot', evaluateAiCrawlers(BLOCK_ALL).every((v) => !v.allowed));

console.log('\n[12] sitemap discovery');
const discovered = discoverSitemapUrls(robots, 'https://example.com');
eq('uses declared sitemaps', discovered.length, 2);
assert('falls back to conventions', discoverSitemapUrls(NO_GROUPS, 'https://example.com').length === 3);

// ===========================================================================
console.log('\n[13] sitemap — urlset');
const URLSET = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://example.com/</loc>
    <lastmod>2026-05-01</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc><![CDATA[https://example.com/cdata-page]]></loc>
  </url>
  <url>
    <loc>https://example.com/search?q=a&amp;b=2</loc>
    <changefreq>hourly</changefreq>
  </url>
  <url><loc>mailto:nope@example.com</loc></url>
  <url><lastmod>2026-01-01</lastmod></url>
</urlset>`;
const urlset = parseSitemap(URLSET);
eq('kind is urlset', urlset.kind, 'urlset');
eq('three usable entries', urlset.entries.length, 3);
eq('lastmod parsed', urlset.entries[0]?.lastmod?.getUTCFullYear(), 2026);
eq('priority parsed', urlset.entries[0]?.priority, 1);
eq('changefreq normalised', urlset.entries[0]?.changefreq, 'daily');
eq('CDATA unwrapped', urlset.entries[1]?.loc, 'https://example.com/cdata-page');
eq('entity decoded then normalised', urlset.entries[2]?.loc, 'https://example.com/search?b=2&q=a');
assert('non-crawlable loc reported', urlset.warnings.some((w) => w.includes('not crawlable')));
assert('missing loc reported', urlset.warnings.some((w) => w.includes('no <loc>')));
eq('no fatal errors', urlset.errors.length, 0);

console.log('\n[14] sitemap — index, namespaces, invalid values');
const INDEX = `<?xml version="1.0"?>
<sm:sitemapindex xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sm:sitemap><sm:loc>https://example.com/sitemap-1.xml</sm:loc><sm:lastmod>2026-06-15T10:00:00Z</sm:lastmod></sm:sitemap>
  <sm:sitemap><sm:loc>https://example.com/sitemap-2.xml</sm:loc></sm:sitemap>
</sm:sitemapindex>`;
const index = parseSitemap(INDEX);
eq('namespace-prefixed index detected', index.kind, 'sitemapindex');
eq('two child sitemaps', index.sitemaps.length, 2);
eq('entries stays empty for an index', index.entries.length, 0);
eq('ISO lastmod parsed', index.sitemaps[0]?.lastmod?.getUTCMonth(), 5);

const BAD_VALUES = parseSitemap(`<urlset><url><loc>https://example.com/a</loc><priority>7</priority><changefreq>often</changefreq><lastmod>last tuesday</lastmod></url></urlset>`);
eq('out-of-range priority dropped', BAD_VALUES.entries[0]?.priority, null);
eq('unparsable lastmod dropped', BAD_VALUES.entries[0]?.lastmod, null);
assert('invalid changefreq warned', BAD_VALUES.warnings.some((w) => w.includes('changefreq')));
assert('entry still usable', BAD_VALUES.entries.length === 1);

eq('empty input is an error', parseSitemap('').errors.length > 0, true);
eq('wrong root is an error', parseSitemap('<rss><channel/></rss>').kind, 'unknown');
eq('urlset with no entries is an error', parseSitemap('<urlset></urlset>').errors.length > 0, true);
eq('W3C year-only lastmod', parseLastmod('2026')?.getUTCFullYear(), 2026);
eq('garbage lastmod', parseLastmod('not-a-date'), null);

console.log('\n[15] sitemap — gzip and plain text');
const gz = parseSitemap(gzipSync(Buffer.from(URLSET, 'utf8')));
assert('gzip detected by magic number', gz.wasGzipped === true);
eq('gzip parses identically', gz.entries.length, 3);
assert('corrupt gzip fails cleanly', parseSitemap(Buffer.from([0x1f, 0x8b, 0x00, 0x01])).errors.some((e) => e.includes('gzip')));

const TEXT = parseSitemap('https://example.com/a\n# a comment\n\nhttps://example.com/b\nnot-a-url\n');
eq('text sitemap detected', TEXT.kind, 'text');
eq('comments and blanks skipped', TEXT.entries.length, 2);
assert('bad text line warned', TEXT.warnings.length === 1);

console.log('\n[16] walkSitemaps — nesting, dedupe, cycles');
const DOCS: Record<string, string> = {
  'https://example.com/sitemap.xml': `<sitemapindex><sitemap><loc>https://example.com/s1.xml</loc></sitemap><sitemap><loc>https://example.com/s2.xml</loc></sitemap></sitemapindex>`,
  'https://example.com/s1.xml': `<urlset><url><loc>https://example.com/p1</loc></url><url><loc>https://example.com/p2</loc></url></urlset>`,
  'https://example.com/s2.xml': `<urlset><url><loc>https://example.com/p2</loc></url><url><loc>https://example.com/p3</loc></url></urlset>`,
};
const walked = await walkSitemaps(['https://example.com/sitemap.xml'], async (u) => DOCS[u] ?? null);
eq('leaves flattened and deduped', walked.urls.length, 3);
eq('three documents visited', walked.visited.length, 3);
eq('no walk errors', walked.errors.length, 0);

const CYCLE: Record<string, string> = {
  'https://example.com/a.xml': `<sitemapindex><sitemap><loc>https://example.com/b.xml</loc></sitemap></sitemapindex>`,
  'https://example.com/b.xml': `<sitemapindex><sitemap><loc>https://example.com/a.xml</loc></sitemap></sitemapindex>`,
};
const cycled = await walkSitemaps(['https://example.com/a.xml'], async (u) => CYCLE[u] ?? null);
assert('cycle terminates', cycled.visited.length === 2, `${cycled.visited.length} visited`);

const missing = await walkSitemaps(['https://example.com/gone.xml'], async () => null);
assert('fetch failure recorded, no throw', missing.errors.length === 1);

const deep = await walkSitemaps(['https://example.com/a.xml'], async (u) => CYCLE[u] ?? null, { maxDepth: 0 });
assert('maxDepth respected', deep.errors.some((e) => e.includes('nesting')));

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
