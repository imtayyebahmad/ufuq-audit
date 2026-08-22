import { gunzipSync } from 'node:zlib';
import { normalizeUrl } from './normalize.ts';

/**
 * Sitemap parsing: XML urlsets, XML sitemap indexes, gzip, and plain-text.
 *
 * Deliberately regex-based rather than pulling in an XML parser. Sitemaps are a
 * fixed, shallow, machine-generated grammar — but they are also frequently
 * *slightly* malformed in the wild (stray ampersands, missing namespaces, BOMs
 * mid-file). A strict DOM parser throws on the whole document; this extracts
 * every well-formed entry and reports the rest as warnings, which is what the
 * `tech.sitemap.invalid` check wants to surface anyway.
 */

/** sitemaps.org limits. Exceeding either makes engines reject the file. */
export const MAX_SITEMAP_URLS = 50_000;
export const MAX_SITEMAP_BYTES = 52_428_800; // 50 MiB uncompressed

export interface SitemapEntry {
  loc: string;
  lastmod: Date | null;
  changefreq: string | null;
  priority: number | null;
}

export type SitemapKind = 'urlset' | 'sitemapindex' | 'text' | 'unknown';

export interface SitemapParseResult {
  kind: SitemapKind;
  /** Page URLs, for kind 'urlset' | 'text'. */
  entries: SitemapEntry[];
  /** Child sitemap URLs, for kind 'sitemapindex'. */
  sitemaps: SitemapEntry[];
  /** Fatal problems — these make the sitemap invalid. */
  errors: string[];
  /** Non-fatal problems worth reporting to the user. */
  warnings: string[];
  byteLength: number;
  wasGzipped: boolean;
}

const XML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
};

function decodeXml(value: string): string {
  return value
    .replace(/&(?:amp|lt|gt|quot|apos);/g, (m) => XML_ENTITIES[m] ?? m)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(Number.parseInt(dec, 10)));
}

function safeCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

/** Unwrap CDATA and decode entities. Order matters: CDATA content is literal. */
function textContent(raw: string): string {
  const cdata = raw.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return (cdata[1] ?? '').trim();
  return decodeXml(raw).trim();
}

/** Tag matcher tolerant of namespace prefixes: `<loc>`, `<sm:loc>`. */
function tagPattern(name: string, flags = ''): RegExp {
  return new RegExp(`<(?:[A-Za-z0-9_.-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_.-]+:)?${name}>`, flags);
}

function firstTag(block: string, name: string): string | null {
  const match = block.match(tagPattern(name));
  return match ? textContent(match[1] ?? '') : null;
}

/** W3C Datetime, which is what the spec requires for `lastmod`. */
export function parseLastmod(value: string | null): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^\d{4}(-\d{2}(-\d{2}([T ].+)?)?)?$/.test(trimmed)) return null;
  const date = new Date(trimmed.length === 4 ? `${trimmed}-01-01` : trimmed);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parsePriority(value: string | null, warnings: string[]): number | null {
  if (value === null) return null;
  const num = Number.parseFloat(value);
  if (!Number.isFinite(num)) return null;
  if (num < 0 || num > 1) {
    warnings.push(`priority "${value}" is outside the 0.0-1.0 range`);
    return null;
  }
  return num;
}

const VALID_CHANGEFREQ = new Set(['always', 'hourly', 'daily', 'weekly', 'monthly', 'yearly', 'never']);

export interface ParseSitemapOptions {
  /** Sitemap URL, used to resolve relative <loc> values and to report context. */
  sourceUrl?: string;
  /** Cap entries to avoid unbounded memory on a hostile sitemap. */
  maxEntries?: number;
}

/**
 * Parse a sitemap from raw bytes or text.
 *
 * Transparently gunzips `.xml.gz` payloads (detected by magic number, not by
 * file extension — plenty of servers serve gzip from a `.xml` URL).
 */
export function parseSitemap(
  input: string | Buffer,
  options: ParseSitemapOptions = {},
): SitemapParseResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const maxEntries = options.maxEntries ?? MAX_SITEMAP_URLS;

  let buffer = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  let wasGzipped = false;

  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
    try {
      buffer = gunzipSync(buffer);
      wasGzipped = true;
    } catch (err) {
      return {
        kind: 'unknown',
        entries: [],
        sitemaps: [],
        errors: [`gzip decompression failed: ${(err as Error).message}`],
        warnings,
        byteLength: buffer.length,
        wasGzipped: true,
      };
    }
  }

  const byteLength = buffer.length;
  if (byteLength > MAX_SITEMAP_BYTES) {
    errors.push(
      `Sitemap is ${(byteLength / 1_048_576).toFixed(1)}MB uncompressed, over the 50MB limit`,
    );
  }

  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const trimmed = text.trim();

  if (!trimmed) {
    return { kind: 'unknown', entries: [], sitemaps: [], errors: ['Sitemap is empty'], warnings, byteLength, wasGzipped };
  }

  // ---- Plain-text sitemap ------------------------------------------------
  if (!trimmed.startsWith('<')) {
    const entries: SitemapEntry[] = [];
    for (const line of trimmed.split(/\r\n|\r|\n/)) {
      const candidate = line.trim();
      if (!candidate || candidate.startsWith('#')) continue;
      const normalized = normalizeUrl(candidate, options.sourceUrl);
      if (normalized) entries.push({ loc: normalized, lastmod: null, changefreq: null, priority: null });
      else warnings.push(`Skipped non-crawlable line: "${candidate.slice(0, 80)}"`);
      if (entries.length >= maxEntries) break;
    }
    if (entries.length === 0) errors.push('Text sitemap contained no usable URLs');
    if (entries.length >= MAX_SITEMAP_URLS) errors.push(`Sitemap exceeds the ${MAX_SITEMAP_URLS} URL limit`);
    return { kind: 'text', entries, sitemaps: [], errors, warnings, byteLength, wasGzipped };
  }

  // ---- XML ---------------------------------------------------------------
  const isIndex = tagPattern('sitemapindex').test(trimmed) || /<(?:[A-Za-z0-9_.-]+:)?sitemapindex\b/.test(trimmed);
  const isUrlset = /<(?:[A-Za-z0-9_.-]+:)?urlset\b/.test(trimmed);

  if (!isIndex && !isUrlset) {
    errors.push('XML root is neither <urlset> nor <sitemapindex>');
    return { kind: 'unknown', entries: [], sitemaps: [], errors, warnings, byteLength, wasGzipped };
  }

  const blockName = isIndex ? 'sitemap' : 'url';
  const collected: SitemapEntry[] = [];
  const blockRegex = tagPattern(blockName, 'g');
  let match: RegExpExecArray | null;
  let skippedNoLoc = 0;
  let skippedBadLoc = 0;

  while ((match = blockRegex.exec(trimmed)) !== null) {
    const block = match[1] ?? '';
    const loc = firstTag(block, 'loc');
    if (!loc) {
      skippedNoLoc++;
      continue;
    }
    const normalized = normalizeUrl(loc, options.sourceUrl);
    if (!normalized) {
      skippedBadLoc++;
      continue;
    }

    const changefreq = firstTag(block, 'changefreq');
    if (changefreq && !VALID_CHANGEFREQ.has(changefreq.toLowerCase())) {
      warnings.push(`Invalid changefreq "${changefreq}"`);
    }

    collected.push({
      loc: normalized,
      lastmod: parseLastmod(firstTag(block, 'lastmod')),
      changefreq: changefreq ? changefreq.toLowerCase() : null,
      priority: parsePriority(firstTag(block, 'priority'), warnings),
    });

    if (collected.length >= maxEntries) {
      warnings.push(`Stopped after ${maxEntries} entries`);
      break;
    }
  }

  if (skippedNoLoc > 0) warnings.push(`${skippedNoLoc} <${blockName}> entries had no <loc>`);
  if (skippedBadLoc > 0) warnings.push(`${skippedBadLoc} <loc> values were not crawlable URLs`);
  if (collected.length === 0) errors.push(`Sitemap declared <${isIndex ? 'sitemapindex' : 'urlset'}> but contained no usable entries`);
  if (collected.length >= MAX_SITEMAP_URLS) errors.push(`Sitemap exceeds the ${MAX_SITEMAP_URLS} URL limit`);

  return {
    kind: isIndex ? 'sitemapindex' : 'urlset',
    entries: isIndex ? [] : collected,
    sitemaps: isIndex ? collected : [],
    errors,
    warnings,
    byteLength,
    wasGzipped,
  };
}

// ---------------------------------------------------------------------------
//  Recursive traversal
// ---------------------------------------------------------------------------

export interface SitemapTreeResult {
  urls: SitemapEntry[];
  /** Every sitemap document actually fetched, with its own diagnostics. */
  visited: Array<{ url: string; kind: SitemapKind; count: number; errors: string[]; warnings: string[] }>;
  errors: string[];
}

export interface WalkOptions {
  maxSitemaps?: number;
  maxDepth?: number;
  maxUrls?: number;
}

/**
 * Walk a sitemap index to its leaves.
 *
 * `fetcher` is injected so this stays pure and unit-testable — the crawler
 * supplies the real HTTP client, tests supply a map. Cycle detection is on
 * fetched URL, because sitemap indexes referencing each other is a real and
 * common misconfiguration, not a hypothetical one.
 */
export async function walkSitemaps(
  rootUrls: string[],
  fetcher: (url: string) => Promise<Buffer | string | null>,
  options: WalkOptions = {},
): Promise<SitemapTreeResult> {
  const maxSitemaps = options.maxSitemaps ?? 50;
  const maxDepth = options.maxDepth ?? 3;
  const maxUrls = options.maxUrls ?? MAX_SITEMAP_URLS;

  const urls: SitemapEntry[] = [];
  const visited: SitemapTreeResult['visited'] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const seenUrls = new Set<string>();

  const queue: Array<{ url: string; depth: number }> = rootUrls.map((url) => ({ url, depth: 0 }));

  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    if (visited.length >= maxSitemaps) {
      errors.push(`Stopped after ${maxSitemaps} sitemap documents`);
      break;
    }
    if (seen.has(next.url)) continue;
    seen.add(next.url);

    let payload: Buffer | string | null;
    try {
      payload = await fetcher(next.url);
    } catch (err) {
      errors.push(`Failed to fetch ${next.url}: ${(err as Error).message}`);
      continue;
    }
    if (payload === null) {
      errors.push(`Failed to fetch ${next.url}`);
      continue;
    }

    const parsed = parseSitemap(payload, { sourceUrl: next.url });
    visited.push({
      url: next.url,
      kind: parsed.kind,
      count: parsed.entries.length + parsed.sitemaps.length,
      errors: parsed.errors,
      warnings: parsed.warnings,
    });

    for (const entry of parsed.entries) {
      if (seenUrls.has(entry.loc)) continue;
      seenUrls.add(entry.loc);
      urls.push(entry);
      if (urls.length >= maxUrls) break;
    }
    if (urls.length >= maxUrls) {
      errors.push(`Stopped after ${maxUrls} URLs`);
      break;
    }

    if (parsed.sitemaps.length > 0) {
      if (next.depth >= maxDepth) {
        errors.push(`Sitemap nesting deeper than ${maxDepth} at ${next.url}`);
        continue;
      }
      for (const child of parsed.sitemaps) {
        if (!seen.has(child.loc)) queue.push({ url: child.loc, depth: next.depth + 1 });
      }
    }
  }

  return { urls, visited, errors };
}
