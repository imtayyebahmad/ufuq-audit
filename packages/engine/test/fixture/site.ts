/**
 * Deliberately broken fixture site.
 *
 * Every defect here is planted to trip a specific seeded check, and each page
 * declares which `IssueType.key`s it should produce. That turns the fixture
 * into an oracle: M2 asserts crawl mechanics against it, and from M4 the rule
 * engine can be scored against `expectedIssues` directly rather than against
 * hand-maintained snapshots.
 *
 * Zero dependencies — pages are generated, not stored as files, so the whole
 * site is one readable table.
 */

export interface FixturePage {
  path: string;
  status?: number;
  /** Location header for 3xx responses. */
  redirectTo?: string;
  contentType?: string;
  /** Raw body. When omitted, `html` builds one. */
  body?: string;
  html?: {
    title?: string | null;
    metaDescription?: string | null;
    h1?: string | null;
    h2s?: string[];
    robots?: string;
    canonical?: string;
    lang?: string | null;
    /** Rendered as <a href>. */
    links?: string[];
    /** [src, alt] — null alt omits the attribute entirely. */
    images?: Array<[string, string | null]>;
    /** Word count target for the body copy. */
    words?: number;
    jsonLd?: unknown[];
    extra?: string;
  };
  headers?: Record<string, string>;
  /** IssueType.keys this page is planted to trigger. */
  expectedIssues?: string[];
  /** Not linked from anywhere — reachable only via sitemap. */
  orphan?: boolean;
  /** Excluded from the sitemap. */
  notInSitemap?: boolean;
  note?: string;
}

const LOREM =
  'Search engines and answer engines both need to understand what a page is about before they can rank or cite it. ' +
  'Clear structure, explicit markup, and unambiguous language all contribute to that understanding. ' +
  'This paragraph exists purely to give the page a realistic word count for content checks. ';

function words(count: number): string {
  const source = LOREM.split(/\s+/);
  const out: string[] = [];
  while (out.length < count) out.push(...source);
  return out.slice(0, count).join(' ');
}

function renderHtml(page: FixturePage): string {
  const h = page.html ?? {};
  const parts: string[] = [];
  parts.push('<!doctype html>');
  parts.push(h.lang === null ? '<html>' : `<html lang="${h.lang ?? 'en'}">`);
  parts.push('<head><meta charset="utf-8">');
  if (h.title !== null && h.title !== undefined) parts.push(`<title>${h.title}</title>`);
  if (h.metaDescription) parts.push(`<meta name="description" content="${h.metaDescription}">`);
  if (h.robots) parts.push(`<meta name="robots" content="${h.robots}">`);
  if (h.canonical) parts.push(`<link rel="canonical" href="${h.canonical}">`);
  for (const block of h.jsonLd ?? []) {
    parts.push(`<script type="application/ld+json">${JSON.stringify(block)}</script>`);
  }
  parts.push('</head><body>');
  if (h.h1) parts.push(`<h1>${h.h1}</h1>`);
  for (const h2 of h.h2s ?? []) parts.push(`<h2>${h2}</h2>`);
  if (h.words) parts.push(`<p>${words(h.words)}</p>`);
  for (const [src, alt] of h.images ?? []) {
    parts.push(alt === null ? `<img src="${src}">` : `<img src="${src}" alt="${alt}">`);
  }
  for (const href of h.links ?? []) parts.push(`<a href="${href}">${href}</a>`);
  if (h.extra) parts.push(h.extra);
  parts.push('</body></html>');
  return parts.join('\n');
}

// ---------------------------------------------------------------------------
//  The site
// ---------------------------------------------------------------------------

export const FIXTURE_PAGES: FixturePage[] = [
  {
    path: '/',
    note: 'Healthy homepage — the control case. Should raise nothing.',
    html: {
      title: 'Ufuq Fixture Site — Home',
      metaDescription:
        'A deliberately broken test site used to verify every UfuqAudit rule against known-good expectations.',
      h1: 'Ufuq Fixture Site',
      h2s: ['What is this site?', 'How does the crawler use it?'],
      canonical: 'http://HOST/',
      words: 420,
      images: [['/img/hero.png', 'Fixture site hero image']],
      links: [
        '/good/about',
        '/broken/no-title',
        '/broken/no-meta',
        '/broken/no-h1',
        '/broken/thin',
        '/broken/multi-h1',
        '/broken/skipped-heading',
        '/broken/missing-alt',
        '/broken/no-lang',
        '/broken/noindex',
        '/broken/canonical-elsewhere',
        '/broken/no-canonical',
        '/broken/duplicate-a',
        '/broken/duplicate-b',
        '/redirect/chain-1',
        '/redirect/temporary',
        '/redirect/loop-1',
        '/status/404',
        '/status/500',
        '/deep/1',
        '/blocked/secret',
        '/aeo/no-answer',
        '/geo/no-author',
      ],
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          name: 'Ufuq Fixture',
          url: 'http://HOST/',
          logo: 'http://HOST/img/logo.png',
          sameAs: ['https://example.com/a', 'https://example.com/b', 'https://example.com/c'],
        },
      ],
    },
  },
  {
    path: '/good/about',
    note: 'Second healthy page, gives the homepage a clean outbound link.',
    html: {
      title: 'About the Ufuq Fixture Site',
      metaDescription: 'Why this fixture exists and what each planted defect is designed to catch.',
      h1: 'About this fixture',
      h2s: ['Who maintains it?', 'How often does it change?'],
      canonical: 'http://HOST/good/about',
      words: 380,
      images: [['/img/team.png', 'The team behind the fixture']],
      links: ['/', '/good/contact'],
    },
  },
  {
    path: '/good/contact',
    note: 'Depth-2 page, used to prove click-depth tracking.',
    html: {
      title: 'Contact — Ufuq Fixture Site',
      metaDescription: 'How to reach the maintainers of the Ufuq fixture site for questions.',
      h1: 'Contact us',
      canonical: 'http://HOST/good/contact',
      words: 320,
      links: ['/'],
    },
  },

  // ---- Content SEO defects ----------------------------------------------
  {
    path: '/broken/no-title',
    expectedIssues: ['content.title.missing'],
    html: { title: null, metaDescription: 'This page has no title tag at all.', h1: 'Missing title', words: 350, links: ['/'] },
  },
  {
    path: '/broken/no-meta',
    expectedIssues: ['content.meta.missing'],
    html: { title: 'No meta description here', h1: 'Missing meta', words: 350, links: ['/'] },
  },
  {
    path: '/broken/no-h1',
    expectedIssues: ['content.h1.missing'],
    html: { title: 'No H1 on this page', metaDescription: 'The body starts at H2 with no H1 anywhere.', h1: null, h2s: ['Straight to H2'], words: 350, links: ['/'] },
  },
  {
    path: '/broken/multi-h1',
    expectedIssues: ['content.h1.multiple'],
    html: {
      title: 'Three H1s compete for the topic',
      metaDescription: 'This page declares three separate H1 elements.',
      h1: 'First H1',
      words: 350,
      links: ['/'],
      extra: '<h1>Second H1</h1><h1>Third H1</h1>',
    },
  },
  {
    path: '/broken/skipped-heading',
    expectedIssues: ['content.heading.hierarchy-broken'],
    html: {
      title: 'Heading levels jump from H2 to H4',
      metaDescription: 'The outline skips H3 entirely, breaking the document hierarchy.',
      h1: 'Broken outline',
      h2s: ['A section'],
      words: 300,
      links: ['/'],
      extra: '<h4>Jumped straight to H4</h4>',
    },
  },
  {
    path: '/broken/missing-alt',
    expectedIssues: ['content.image.alt-missing'],
    html: {
      title: 'Images without alt text',
      metaDescription: 'Four content images, none of which carry an alt attribute.',
      h1: 'Missing alt attributes',
      words: 300,
      images: [['/img/a.png', null], ['/img/b.png', null], ['/img/c.png', null], ['/img/d.png', 'This one is fine']],
      links: ['/'],
    },
  },
  {
    path: '/broken/thin',
    expectedIssues: ['content.thin'],
    html: { title: 'Thin content page', metaDescription: 'Barely any body copy at all on this page.', h1: 'Thin', words: 25, links: ['/'] },
  },
  {
    path: '/broken/no-lang',
    expectedIssues: ['content.lang-missing'],
    html: { title: 'No lang attribute', metaDescription: 'The html element omits the lang attribute entirely.', h1: 'No language declared', lang: null, words: 320, links: ['/'] },
  },
  {
    path: '/broken/duplicate-a',
    expectedIssues: ['content.duplicate', 'content.title.duplicate'],
    html: { title: 'Identical twin page', metaDescription: 'Byte-identical body copy to its twin.', h1: 'Identical twin', words: 340, links: ['/'] },
  },
  {
    path: '/broken/duplicate-b',
    expectedIssues: ['content.duplicate', 'content.title.duplicate'],
    html: { title: 'Identical twin page', metaDescription: 'Byte-identical body copy to its twin.', h1: 'Identical twin', words: 340, links: ['/'] },
  },

  // ---- Indexability / canonical -----------------------------------------
  {
    path: '/broken/noindex',
    expectedIssues: ['tech.indexability.noindex'],
    html: { title: 'Noindexed page', metaDescription: 'Carries a noindex robots meta tag.', h1: 'Noindex', robots: 'noindex, follow', words: 330, links: ['/'] },
  },
  {
    path: '/broken/noindex-header',
    orphan: true,
    expectedIssues: ['tech.indexability.noindex', 'links.orphan-page'],
    headers: { 'X-Robots-Tag': 'noindex' },
    note: 'noindex via header, not meta. Unlinked but sitemap-listed: a true orphan.',
    html: { title: 'Noindex via X-Robots-Tag', metaDescription: 'The directive is in the response header.', h1: 'Header noindex', words: 300 },
  },
  {
    path: '/broken/no-canonical',
    expectedIssues: ['tech.canonical.missing'],
    html: { title: 'No canonical tag', metaDescription: 'This page declares no canonical URL.', h1: 'No canonical', words: 330, links: ['/'] },
  },
  {
    path: '/broken/canonical-elsewhere',
    expectedIssues: ['tech.canonical.non-self-referencing'],
    html: { title: 'Canonicalised away', metaDescription: 'Points its canonical at the homepage despite unique content.', h1: 'Canonical points elsewhere', canonical: 'http://HOST/', words: 330, links: ['/'] },
  },
  {
    path: '/broken/canonical-404',
    orphan: true,
    expectedIssues: ['tech.canonical.points-to-non-200', 'links.orphan-page'],
    html: { title: 'Canonical target is dead', metaDescription: 'The canonical URL returns a 404.', h1: 'Broken canonical', canonical: 'http://HOST/status/404', words: 300 },
  },

  // ---- Redirects ---------------------------------------------------------
  { path: '/redirect/chain-1', status: 301, redirectTo: '/redirect/chain-2', expectedIssues: ['tech.redirect.chain'] },
  { path: '/redirect/chain-2', status: 301, redirectTo: '/redirect/chain-3' },
  { path: '/redirect/chain-3', status: 301, redirectTo: '/good/about' },
  { path: '/redirect/temporary', status: 302, redirectTo: '/good/about', expectedIssues: ['tech.redirect.temporary'] },
  { path: '/redirect/loop-1', status: 301, redirectTo: '/redirect/loop-2', expectedIssues: ['tech.redirect.loop'] },
  { path: '/redirect/loop-2', status: 301, redirectTo: '/redirect/loop-1' },

  // ---- Status codes ------------------------------------------------------
  { path: '/status/404', status: 404, expectedIssues: ['tech.status.4xx', 'links.internal.broken'], body: 'Not Found' },
  { path: '/status/500', status: 500, expectedIssues: ['tech.status.5xx'], body: 'Internal Server Error' },

  // ---- Click depth -------------------------------------------------------
  { path: '/deep/1', html: { title: 'Depth 1', metaDescription: 'First rung of the depth ladder used for click-depth tests.', h1: 'Depth 1', words: 300, links: ['/deep/2'] } },
  { path: '/deep/2', html: { title: 'Depth 2', metaDescription: 'Second rung of the depth ladder used for click-depth tests.', h1: 'Depth 2', words: 300, links: ['/deep/3'] } },
  { path: '/deep/3', html: { title: 'Depth 3', metaDescription: 'Third rung of the depth ladder used for click-depth tests.', h1: 'Depth 3', words: 300, links: ['/deep/4'] } },
  {
    path: '/deep/4',
    expectedIssues: ['links.click-depth-excessive'],
    html: { title: 'Depth 4', metaDescription: 'Four clicks from home, past the recommended depth limit.', h1: 'Depth 4', words: 300, links: ['/'] },
  },

  // ---- robots.txt --------------------------------------------------------
  {
    path: '/blocked/secret',
    expectedIssues: ['tech.indexability.blocked-by-robots'],
    note: 'Linked from the homepage but disallowed in robots.txt — must never be fetched.',
    html: { title: 'Blocked by robots', metaDescription: 'Disallowed in robots.txt.', h1: 'Secret', words: 300 },
  },

  // ---- AEO ---------------------------------------------------------------
  {
    path: '/aeo/no-answer',
    expectedIssues: ['aeo.answer.missing-direct', 'aeo.heading.no-questions', 'aeo.faq.section-missing', 'aeo.content.wall-of-text'],
    html: {
      title: 'What is generative engine optimization?',
      metaDescription: 'Poses a question in the title but never answers it concisely.',
      h1: 'What is generative engine optimization?',
      h2s: ['Background', 'History', 'Further reading'],
      words: 900,
      links: ['/'],
    },
  },

  // ---- GEO ---------------------------------------------------------------
  {
    path: '/geo/no-author',
    expectedIssues: ['geo.eeat.author-missing', 'geo.freshness.stale', 'schema.article.incomplete'],
    html: {
      title: 'An article with no byline',
      metaDescription: 'Editorial content with no author attribution and a stale modified date.',
      h1: 'Unattributed article',
      words: 600,
      links: ['/'],
      jsonLd: [{ '@context': 'https://schema.org', '@type': 'Article', headline: 'An article with no byline', datePublished: '2019-03-02' }],
    },
  },
];

// ---------------------------------------------------------------------------
//  Site-level fixtures
// ---------------------------------------------------------------------------

export const FIXTURE_ROBOTS_TXT = `# Ufuq fixture site
User-agent: *
Disallow: /blocked/
Crawl-delay: 0

User-agent: GPTBot
Disallow: /

User-agent: Google-Extended
Disallow: /

Sitemap: http://HOST/sitemap.xml
`;

/** Site-scope defects that have no single owning page. */
export const FIXTURE_SITE_ISSUES = [
  'geo.crawler.gptbot-blocked',
  'geo.crawler.google-extended-blocked',
  'geo.llms-txt.missing',
  'sec.https.not-enforced', // fixture serves plain HTTP by design
  'sec.csp.missing',
  'sec.headers.missing',
  'tech.sitemap.url-not-indexable', // sitemap lists /broken/noindex
];
// Deliberately NOT listed: sec.hsts.missing. Browsers ignore Strict-Transport-
// Security when it does not arrive over TLS, so the check is Not Applicable on
// a plain-HTTP origin. Asserting it here would have forced the rule to report a
// finding the customer cannot act on.

/**
 * Real defects the fixture exhibits without having been built for them.
 *
 * `expectedIssues` above lists defects that were *planted*. This list is what
 * a complete audit of that site additionally turns up — no Cache-Control from
 * the test server, no OpenGraph tags anywhere, a 24-character homepage title,
 * no privacy page. Every entry was verified against the fixture source before
 * being accepted.
 *
 * Kept separate, and asserted exactly, so that a NEW finding appearing here
 * fails the M4 suite rather than being quietly absorbed as "probably fine".
 */
export const FIXTURE_INCIDENTAL_ISSUES = [
  'aeo.answer.too-long',            // 420-word single paragraphs
  'aeo.citation.unsourced-claims',  // statistics with no attribution
  'aeo.definition.missing',
  'aeo.structure.no-lists-or-tables', // /aeo/no-answer is 900 words of prose
  'content.meta.duplicate',         // the duplicate twins share a description
  'content.meta.length',
  'content.opengraph.incomplete',   // no og:* tags anywhere in the fixture
  'content.readability-poor',
  'content.title.length',           // homepage title is 24 chars
  'geo.citation.no-statistics',
  'geo.eeat.no-trust-pages',        // no /privacy page
  'perf.cache-headers.missing',     // fixture server sends no Cache-Control
  'perf.compression.missing',       // fixture server does not compress
  'perf.image.missing-dimensions',
  'perf.image.unoptimized',         // PNG with no srcset
  'schema.breadcrumb.missing',
  'schema.missing',                 // most fixture pages ship no JSON-LD
];

export function buildSitemap(host: string): string {
  const urls = FIXTURE_PAGES.filter((p) => !p.notInSitemap && (p.status ?? 200) === 200)
    .map((p) => `  <url><loc>http://${host}${p.path}</loc><lastmod>2026-06-01</lastmod></url>`)
    .join('\n');
  // Includes /broken/noindex on purpose, to trip tech.sitemap.url-not-indexable.
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`;
}

export function renderPage(page: FixturePage, host: string): string {
  if (page.body !== undefined) return page.body;
  return renderHtml(page).replaceAll('HOST', host);
}

/** Every issue key the fixture is planted to produce — the oracle for M4+. */
export const FIXTURE_EXPECTED_ISSUE_KEYS: string[] = [
  ...new Set([
    ...FIXTURE_PAGES.flatMap((p) => p.expectedIssues ?? []),
    ...FIXTURE_SITE_ISSUES,
    ...FIXTURE_INCIDENTAL_ISSUES,
  ]),
].sort();
