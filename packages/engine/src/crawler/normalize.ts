import { createHash } from 'node:crypto';

/**
 * URL normalisation — the highest-leverage file in the crawler.
 *
 * Every dedupe decision, canonical comparison, orphan-page calculation, and
 * internal-vs-external classification depends on two URLs that mean the same
 * thing producing the same `urlHash`. Get this wrong and the crawler either
 * re-fetches the same page forever or silently merges distinct pages.
 *
 * Deliberately conservative: it only strips things that provably cannot change
 * what the server returns. Notably it does NOT collapse duplicate slashes or
 * rewrite `/index.html` to `/` — plenty of real servers treat those as
 * different resources, and a false merge is far worse than a duplicate fetch.
 */

/** Schemes we can crawl. Everything else normalises to null. */
const CRAWLABLE_SCHEMES = new Set(['http:', 'https:']);

/**
 * Params that are provably presentational: they identify a traffic source, not
 * a resource. Stripping them collapses the long tail of campaign URLs that
 * would otherwise each look like a distinct page.
 */
export const TRACKING_PARAMS: readonly string[] = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'utm_id', 'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic',
  'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid',
  'fbclid', 'msclkid', 'yclid', 'twclid', 'ttclid', 'igshid', 'ScCid',
  'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'hsCtaTracking',
  'vero_conv', 'vero_id', 'oly_anon_id', 'oly_enc_id', '_openstat',
  'mkt_tok', 'trk', 'trkCampaign', 'sc_campaign', 'sc_channel',
  'pk_campaign', 'pk_kwd', 'piwik_campaign', 'matomo_campaign',
  'ref_src', 'ref_url', 's_kwcid', 'ef_id',
];

const TRACKING_PREFIXES = ['utm_', 'pk_', 'piwik_', 'matomo_', 'hsa_'];

export interface NormalizeOptions {
  /**
   * 'preserve' keeps the URL as authored (default — safest).
   * 'strip'/'add' force one convention, used once the crawler has detected the
   * site's actual policy from how it redirects.
   */
  trailingSlash?: 'preserve' | 'strip' | 'add';
  /** Remove known tracking params. Default true. */
  stripTracking?: boolean;
  /** Sort remaining query params so ?a=1&b=2 and ?b=2&a=1 hash alike. Default true. */
  sortParams?: boolean;
  /** Drop the query string entirely. Used for faceted-navigation containment. */
  stripQuery?: boolean;
  /** Extra site-specific params to strip (e.g. sessionid). */
  extraStripParams?: readonly string[];
}

const DEFAULTS: Required<Omit<NormalizeOptions, 'extraStripParams'>> = {
  trailingSlash: 'preserve',
  stripTracking: true,
  sortParams: true,
  stripQuery: false,
};

function isTracking(name: string, extra: readonly string[]): boolean {
  const lower = name.toLowerCase();
  if (TRACKING_PARAMS.some((p) => p.toLowerCase() === lower)) return true;
  if (TRACKING_PREFIXES.some((p) => lower.startsWith(p))) return true;
  return extra.some((p) => p.toLowerCase() === lower);
}

/**
 * Percent-encoding is case-insensitive in the octet, but byte-comparison is
 * not: %2f and %2F are the same resource. RFC 3986 says normalise to uppercase.
 */
function upperPercentEncodings(value: string): string {
  return value.replace(/%[0-9a-fA-F]{2}/g, (m) => m.toUpperCase());
}

/**
 * Normalise a URL to its canonical crawlable form.
 *
 * @param input Absolute or relative URL, as authored in the HTML.
 * @param base  The *response* URL of the page it was found on — not the request
 *              URL. After a redirect those differ, and resolving against the
 *              request URL produces links to pages that never existed.
 * @returns Normalised absolute URL, or null if it is not crawlable
 *          (mailto:, tel:, javascript:, data:, blob:, malformed, or empty).
 */
export function normalizeUrl(
  input: string,
  base?: string,
  options: NormalizeOptions = {},
): string | null {
  const opts = { ...DEFAULTS, ...options };
  const extra = options.extraStripParams ?? [];

  const raw = input?.trim();
  if (!raw) return null;
  // A bare fragment or an empty href points at the current page, not a new one.
  if (raw.startsWith('#')) return null;

  let url: URL;
  try {
    url = base ? new URL(raw, base) : new URL(raw);
  } catch {
    return null;
  }

  if (!CRAWLABLE_SCHEMES.has(url.protocol)) return null;

  // Scheme and host are case-insensitive; the URL parser lowercases both and
  // applies punycode to IDNs for us.
  if (
    (url.protocol === 'http:' && url.port === '80') ||
    (url.protocol === 'https:' && url.port === '443')
  ) {
    url.port = '';
  }

  // Fragments are never sent to the server.
  url.hash = '';

  // ---- Query ------------------------------------------------------------
  if (opts.stripQuery) {
    url.search = '';
  } else if (url.search) {
    const kept: Array<[string, string]> = [];
    for (const [name, value] of url.searchParams) {
      if (opts.stripTracking && isTracking(name, extra)) continue;
      kept.push([name, value]);
    }
    if (opts.sortParams) {
      kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
    }
    const params = new URLSearchParams();
    for (const [name, value] of kept) params.append(name, value);
    const qs = params.toString();
    url.search = qs ? `?${qs}` : '';
  }

  // ---- Path -------------------------------------------------------------
  // The URL parser already resolved dot segments. Only casing of escapes left.
  let pathname = upperPercentEncodings(url.pathname);
  if (pathname === '') pathname = '/';

  if (pathname !== '/') {
    if (opts.trailingSlash === 'strip' && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    } else if (opts.trailingSlash === 'add' && !pathname.endsWith('/') && !hasFileExtension(pathname)) {
      pathname = `${pathname}/`;
    }
  }
  url.pathname = pathname;

  return upperPercentEncodings(url.toString());
}

/** Last path segment looks like a file (`/report.pdf`), so no slash is added. */
function hasFileExtension(pathname: string): boolean {
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  return /\.[a-zA-Z0-9]{1,8}$/.test(last);
}

/**
 * Btree-safe uniqueness key. URLs routinely exceed the Postgres index size
 * limit, so `CrawlUrl` and `AuditPage` key off this instead.
 */
export function urlHash(normalizedUrl: string): string {
  return createHash('sha256').update(normalizedUrl, 'utf8').digest('hex');
}

/** Normalise and hash in one step. Returns null for non-crawlable input. */
export function normalizeAndHash(
  input: string,
  base?: string,
  options?: NormalizeOptions,
): { url: string; hash: string } | null {
  const url = normalizeUrl(input, base, options);
  return url === null ? null : { url, hash: urlHash(url) };
}

/** Strip exactly one leading `www.` label. */
export function stripWww(hostname: string): string {
  return hostname.replace(/^www\./i, '');
}

/**
 * Same-site test for internal-vs-external link classification.
 *
 * Without a Public Suffix List we cannot distinguish `example.co.uk` from
 * `foo.example.co.uk` perfectly, so subdomain matching is suffix-based. That is
 * correct for the common case and errs toward "internal", which only costs an
 * extra fetch inside a domain the operator already controls.
 */
export function isSameSite(
  a: string,
  b: string,
  { includeSubdomains = false }: { includeSubdomains?: boolean } = {},
): boolean {
  let hostA: string;
  let hostB: string;
  try {
    hostA = stripWww(new URL(a).hostname.toLowerCase());
    hostB = stripWww(new URL(b).hostname.toLowerCase());
  } catch {
    return false;
  }
  if (hostA === hostB) return true;
  if (!includeSubdomains) return false;
  return hostA.endsWith(`.${hostB}`) || hostB.endsWith(`.${hostA}`);
}

/** Path depth: `/` is 0, `/a` is 1, `/a/b/` is 2. Not the same as click depth. */
export function pathDepth(url: string): number {
  try {
    const { pathname } = new URL(url);
    return pathname.split('/').filter(Boolean).length;
  } catch {
    return 0;
  }
}
