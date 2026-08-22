import type { IssueTypeSeed } from './types.ts';

/** Technical SEO engine — 16 checks. Score bucket: TECHNICAL_SEO (25%). */
export const TECHNICAL_CHECKS: IssueTypeSeed[] = [
  {
    key: 'tech.robots.missing',
    name: 'robots.txt is missing',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'SITE',
    defaultSeverity: 'ERROR',
    weight: 6,
    effort: 'LOW',
    description: 'No robots.txt was returned at the site root (non-200 response).',
    whyItMatters:
      'Without robots.txt you cannot declare a sitemap location or control crawler access, and you lose the only place to grant or deny AI crawlers explicitly.',
    howToFix:
      'Publish /robots.txt returning 200 with at least a User-agent: * group and a Sitemap: directive.',
    aiPromptKey: 'robots.generate',
    tags: ['robots', 'crawlability'],
  },
  {
    key: 'tech.robots.blocks-site',
    name: 'robots.txt blocks the entire site',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'SITE',
    defaultSeverity: 'CRITICAL',
    weight: 10,
    effort: 'LOW',
    description: 'robots.txt contains Disallow: / for a major search or AI user-agent.',
    whyItMatters:
      'A site-wide disallow removes the entire site from crawling. This is the single most damaging misconfiguration in technical SEO and is usually a staging config shipped to production.',
    howToFix:
      'Remove the Disallow: / rule from the affected user-agent group. Verify with a robots.txt tester before deploying.',
    tags: ['robots', 'crawlability', 'critical'],
  },
  {
    key: 'tech.sitemap.missing',
    name: 'XML sitemap is missing',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'SITE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'LOW',
    description: 'No XML sitemap was found via robots.txt, /sitemap.xml, or /sitemap_index.xml.',
    whyItMatters:
      'Sitemaps are the primary discovery channel for pages with few internal links, and the fastest way to surface new or updated URLs.',
    howToFix:
      'Generate an XML sitemap of canonical, indexable URLs and reference it from robots.txt with a Sitemap: line.',
    tags: ['sitemap', 'crawlability'],
  },
  {
    key: 'tech.sitemap.invalid',
    name: 'XML sitemap is invalid or oversized',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'SITE',
    defaultSeverity: 'ERROR',
    weight: 6,
    effort: 'MEDIUM',
    description:
      'The sitemap fails XML parsing, exceeds 50,000 URLs, or exceeds 50MB uncompressed.',
    whyItMatters:
      'Search engines reject malformed or oversized sitemaps outright, so every URL inside it loses its discovery channel.',
    howToFix:
      'Fix the XML syntax and split large sitemaps into shards of under 50,000 URLs referenced from a sitemap index.',
    thresholds: { maxUrls: 50000, maxBytes: 52428800 },
    tags: ['sitemap'],
  },
  {
    key: 'tech.sitemap.url-not-indexable',
    name: 'Sitemap contains non-indexable URLs',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'LOW',
    description:
      'URLs listed in the sitemap are noindexed, canonicalised elsewhere, redirected, or return a non-200 status.',
    whyItMatters:
      'A sitemap is a statement of intent. Listing URLs you do not want indexed sends a contradictory signal and wastes crawl budget.',
    howToFix:
      'Remove non-canonical, redirected, noindexed, and error URLs from the sitemap so it lists only indexable canonicals.',
    tags: ['sitemap', 'indexability'],
  },
  {
    key: 'tech.indexability.noindex',
    name: 'Page is set to noindex',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'CRITICAL',
    weight: 10,
    effort: 'LOW',
    description:
      'The page carries a noindex directive via a robots meta tag or an X-Robots-Tag header.',
    whyItMatters:
      'A noindexed page cannot rank at all. On a production URL this is almost always unintended and is the most common cause of sudden traffic loss.',
    howToFix:
      'Remove the noindex directive from the meta robots tag or the X-Robots-Tag response header, then request reindexing in Search Console.',
    tags: ['indexability', 'critical'],
  },
  {
    key: 'tech.indexability.blocked-by-robots',
    name: 'Page is blocked by robots.txt',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'CRITICAL',
    weight: 9,
    effort: 'LOW',
    description: 'An internally linked page matches a Disallow rule in robots.txt.',
    whyItMatters:
      'Blocked pages cannot be crawled, so their content and outbound link equity are invisible. Blocking also prevents crawlers from ever seeing a noindex tag on the page.',
    howToFix:
      'Narrow the Disallow pattern so it no longer matches pages you want indexed. Use noindex, not robots.txt, to keep a page out of the index.',
    tags: ['robots', 'indexability', 'critical'],
  },
  {
    key: 'tech.canonical.missing',
    name: 'Canonical tag is missing',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'LOW',
    description: 'The page has no rel="canonical" link element or Link header.',
    whyItMatters:
      'Without an explicit canonical, search engines pick one themselves. Parameterised and syndicated variants can then consolidate onto the wrong URL.',
    howToFix:
      'Add a self-referencing <link rel="canonical" href="..."> with the absolute, HTTPS, canonical-host URL.',
    aiPromptKey: 'canonical.suggest',
    tags: ['canonical', 'duplication'],
  },
  {
    key: 'tech.canonical.points-to-non-200',
    name: 'Canonical points to a broken or redirected URL',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'MEDIUM',
    description: 'The canonical target returns a redirect, a 4xx, or a 5xx status.',
    whyItMatters:
      'A canonical pointing at a dead or redirecting URL is ignored, leaving duplicate consolidation to guesswork and potentially deindexing the page.',
    howToFix: 'Update the canonical to the final, live, 200-status URL.',
    tags: ['canonical', 'redirects'],
  },
  {
    key: 'tech.canonical.non-self-referencing',
    name: 'Canonical points to a different page',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 4,
    effort: 'MEDIUM',
    description:
      'The page canonicalises to a different URL, removing itself from the index in favour of that target.',
    whyItMatters:
      'Legitimate for genuine duplicates, but on unique content it silently suppresses a page that could rank on its own.',
    howToFix:
      'Confirm the target really is the same content. If it is not, switch the page to a self-referencing canonical.',
    tags: ['canonical', 'duplication'],
  },
  {
    key: 'tech.status.4xx',
    name: 'Page returns a 4xx error',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'ERROR',
    weight: 8,
    effort: 'MEDIUM',
    description: 'An internally linked URL returns a 404, 410, or another 4xx status.',
    whyItMatters:
      'Broken URLs waste crawl budget, dead-end users, and discard any link equity pointing at them.',
    howToFix:
      'Restore the page, or 301 it to the closest live equivalent, and update the internal links that point to it.',
    tags: ['status-codes', 'crawlability'],
  },
  {
    key: 'tech.status.5xx',
    name: 'Page returns a 5xx server error',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'CRITICAL',
    weight: 10,
    effort: 'HIGH',
    description: 'The URL returns a 500, 502, 503, or another server-side error status.',
    whyItMatters:
      'Repeated 5xx responses cause search engines to throttle crawling of the whole site and can drop affected URLs from the index within days.',
    howToFix:
      'Investigate application and server logs for the failing route. Return 503 with a Retry-After header only for genuine, temporary maintenance.',
    tags: ['status-codes', 'critical', 'availability'],
  },
  {
    key: 'tech.redirect.chain',
    name: 'Redirect chain detected',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 4,
    effort: 'LOW',
    description: 'The URL passes through two or more redirect hops before reaching a 200.',
    whyItMatters:
      'Every hop adds latency and risks the crawler abandoning the chain. Long chains dilute the signals passed to the destination.',
    howToFix: 'Collapse the chain so the first URL redirects directly to the final destination.',
    thresholds: { maxHops: 1 },
    tags: ['redirects'],
  },
  {
    key: 'tech.redirect.loop',
    name: 'Redirect loop detected',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'CRITICAL',
    weight: 9,
    effort: 'MEDIUM',
    description: 'The URL redirects back into a cycle and never resolves to a final response.',
    whyItMatters:
      'A looping URL is completely inaccessible to both users and crawlers, and the content behind it can never be indexed.',
    howToFix:
      'Trace the redirect rules involved and break the cycle so the URL terminates at a single 200 response.',
    tags: ['redirects', 'critical'],
  },
  {
    key: 'tech.redirect.temporary',
    name: 'Permanent move served as a temporary redirect',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 4,
    effort: 'LOW',
    description: 'The URL uses a 302 or 307 redirect that appears to be a permanent move.',
    whyItMatters:
      'Temporary redirects tell search engines to keep indexing the old URL, which delays consolidation onto the new one.',
    howToFix: 'Change the status to 301 (or 308) where the move is genuinely permanent.',
    tags: ['redirects'],
  },
  {
    key: 'tech.url.inconsistent-host-or-slash',
    name: 'Inconsistent host or trailing-slash handling',
    category: 'TECHNICAL_SEO',
    engine: 'technical',
    scope: 'SITE',
    defaultSeverity: 'ERROR',
    weight: 6,
    effort: 'MEDIUM',
    description:
      'www and non-www, or trailing-slash and non-trailing-slash variants, both resolve with a 200 instead of redirecting to one canonical form.',
    whyItMatters:
      'Each variant is a separate URL to a crawler. Serving all of them creates site-wide duplication and splits link equity across identical pages.',
    howToFix:
      'Pick one canonical host and one trailing-slash convention, then 301 every other variant to it at the server or CDN layer.',
    tags: ['duplication', 'redirects', 'urls'],
  },
];
