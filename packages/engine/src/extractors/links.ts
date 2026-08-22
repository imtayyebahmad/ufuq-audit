import { isSameSite } from '../crawler/normalize.ts';
import { normalizeText, resolveUrl, type PageDocument } from './parse.ts';

/**
 * Link extraction.
 *
 * Regex-based on purpose for M2: the crawler only needs hrefs to expand the
 * frontier, and a full DOM parse per page is wasted work when M3 will parse
 * once and hand every extractor the same tree. The regexes are deliberately
 * permissive — a missed link costs one uncrawled page, while a false positive
 * costs a 404 in the customer's report.
 */

export interface ExtractedLink {
  href: string;
  rel: string[];
  anchorText: string;
  nofollow: boolean;
}

const ANCHOR_RE = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
const HREF_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const REL_RE = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const BASE_RE = /<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

function attr(match: RegExpMatchArray | null): string | null {
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A `<base href>` silently re-roots every relative link on the page. Missing it
 * produces a crawl full of 404s that do not exist on the real site.
 */
export function extractBaseHref(html: string, documentUrl: string): string {
  const found = attr(html.match(BASE_RE));
  if (!found) return documentUrl;
  try {
    return new URL(found, documentUrl).toString();
  } catch {
    return documentUrl;
  }
}

export function extractLinks(html: string): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  ANCHOR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = ANCHOR_RE.exec(html)) !== null) {
    const attrs = match[1] ?? '';
    const href = attr(attrs.match(HREF_RE));
    if (href === null) continue;

    const relRaw = attr(attrs.match(REL_RE)) ?? '';
    const rel = relRaw.split(/\s+/).filter(Boolean).map((r) => r.toLowerCase());

    links.push({
      href: href.trim(),
      rel,
      anchorText: stripTags(match[2] ?? ''),
      // `ugc` and `sponsored` are also non-endorsing; for crawl purposes only
      // `nofollow` changes whether we would follow it under strict settings.
      nofollow: rel.includes('nofollow'),
    });
  }

  return links;
}

/** `<meta name="robots">` content, lowercased. Null when absent. */
export function extractMetaRobots(html: string): string | null {
  const match = html.match(
    /<meta\b[^>]*\bname\s*=\s*(?:"robots"|'robots'|robots)[^>]*\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i,
  );
  const direct = attr(match);
  if (direct !== null) return direct.toLowerCase();

  // Attribute order is not guaranteed: content may precede name.
  const reversed = html.match(
    /<meta\b[^>]*\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))[^>]*\bname\s*=\s*(?:"robots"|'robots'|robots)/i,
  );
  const value = attr(reversed);
  return value === null ? null : value.toLowerCase();
}

/** `<link rel="canonical">` href. Null when absent. */
export function extractCanonical(html: string): string | null {
  const match = html.match(
    /<link\b[^>]*\brel\s*=\s*(?:"canonical"|'canonical'|canonical)[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i,
  );
  const direct = attr(match);
  if (direct !== null) return direct.trim();

  const reversed = html.match(
    /<link\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))[^>]*\brel\s*=\s*(?:"canonical"|'canonical'|canonical)/i,
  );
  const value = attr(reversed);
  return value === null ? null : value.trim();
}

/**
 * Is this page indexable, per its own directives?
 * `xRobotsTag` comes from the response header, which overrides nothing but adds
 * to the meta directive — either one saying noindex is decisive.
 */
export function isIndexable(
  metaRobots: string | null,
  xRobotsTag: string | null,
): { indexable: boolean; reason: string | null } {
  const directives = `${metaRobots ?? ''} ${xRobotsTag ?? ''}`.toLowerCase();
  if (/\bnoindex\b/.test(directives)) {
    return { indexable: false, reason: metaRobots?.includes('noindex') ? 'NOINDEX_META' : 'X_ROBOTS' };
  }
  if (/\bnone\b/.test(directives)) return { indexable: false, reason: 'NOINDEX_META' };
  return { indexable: true, reason: null };
}

// ---------------------------------------------------------------------------
//  Full DOM-based extraction (M3)
//
//  The regex functions above stay: the crawler runs them on every response and
//  only needs hrefs, so a full parse there would be wasted work. Everything
//  below operates on the already-parsed tree.
// ---------------------------------------------------------------------------

export interface PageLink {
  /** Absolute, resolved against <base href>. */
  href: string;
  raw: string;
  anchorText: string;
  rel: string[];
  nofollow: boolean;
  isInternal: boolean;
  /** Anchor conveys nothing about the destination. */
  isGenericAnchor: boolean;
  /** Image-only link — anchor text comes from the image alt, if any. */
  isImageLink: boolean;
}

export interface LinksExtract {
  links: PageLink[];
  internalLinks: PageLink[];
  externalLinks: PageLink[];
  internalLinksOut: number;
  externalLinksOut: number;
  nofollowLinksOut: number;
  genericAnchorCount: number;
  emptyAnchorCount: number;
  /** Unique internal destinations — what the link graph actually needs. */
  uniqueInternalTargets: string[];
}

const GENERIC_ANCHORS = new Set([
  'click here', 'here', 'read more', 'more', 'learn more', 'this', 'link', 'this link',
  'more info', 'more information', 'details', 'see more', 'continue', 'continue reading',
  'go', 'view', 'download', 'next', 'previous',
]);

function isGeneric(text: string, href: string): boolean {
  const normalized = text.trim().toLowerCase().replace(/[.!?…]+$/, '');
  if (normalized === '') return false; // empty is a separate finding
  if (GENERIC_ANCHORS.has(normalized)) return true;
  // A bare URL as anchor text describes nothing a human can read.
  return normalized === href.toLowerCase() || /^https?:\/\//.test(normalized);
}

export function extractPageLinks(doc: PageDocument, siteUrl: string): LinksExtract {
  const { $ } = doc;
  const links: PageLink[] = [];

  $('a[href]').each((_, el) => {
    const $el = $(el);
    const raw = ($el.attr('href') ?? '').trim();
    if (!raw || raw.startsWith('#')) return;

    const href = resolveUrl(doc, raw);
    if (href === null) return;
    if (!/^https?:$/.test(new URL(href).protocol)) return;

    const relRaw = ($el.attr('rel') ?? '').toLowerCase();
    const rel = relRaw.split(/\s+/).filter(Boolean);

    const imgAlt = normalizeText($el.find('img').first().attr('alt'));
    const anchorText = normalizeText($el.text()) || imgAlt;

    links.push({
      href,
      raw,
      anchorText,
      rel,
      nofollow: rel.includes('nofollow'),
      isInternal: isSameSite(href, siteUrl, { includeSubdomains: false }),
      isGenericAnchor: isGeneric(anchorText, href),
      isImageLink: normalizeText($el.text()) === '' && $el.find('img').length > 0,
    });
  });

  const internalLinks = links.filter((l) => l.isInternal);
  const externalLinks = links.filter((l) => !l.isInternal);

  return {
    links,
    internalLinks,
    externalLinks,
    internalLinksOut: internalLinks.length,
    externalLinksOut: externalLinks.length,
    nofollowLinksOut: links.filter((l) => l.nofollow).length,
    genericAnchorCount: links.filter((l) => l.isGenericAnchor).length,
    emptyAnchorCount: links.filter((l) => l.anchorText === '').length,
    uniqueInternalTargets: [...new Set(internalLinks.map((l) => l.href))],
  };
}
