import * as cheerio from 'cheerio';

/**
 * Single parse per page.
 *
 * Every extractor in this directory takes the same `PageDocument`. Parsing once
 * and passing the tree around is not premature optimisation: at 25,000 pages
 * per Agency-tier audit, re-parsing for each of eight extractors is eight full
 * DOM builds per page for no benefit.
 */

export type Cheerio = cheerio.CheerioAPI;

/** Elements whose text is never page content. */
export const NON_CONTENT_SELECTORS = 'script, style, noscript, template, svg, iframe, object, embed';

/**
 * Chrome/boilerplate that repeats across a site. Removing it before counting
 * words is what stops every page on a site with a large footer from passing the
 * `content.thin` check on navigation text alone.
 */
export const BOILERPLATE_SELECTORS = 'nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], .nav, .navbar, .menu, .sidebar, .footer, .header, .breadcrumb, .cookie, .cookie-banner';

/** Preference order for locating the primary content region. */
export const MAIN_CONTENT_SELECTORS = [
  'main',
  '[role="main"]',
  'article',
  '#main',
  '#content',
  '.main-content',
  '.post-content',
  '.entry-content',
  '.article-body',
];

/**
 * Block-level elements. `.text()` concatenates descendants with no separator,
 * so `<p>By Sam Okafor</p><p>Story text.</p>` yields "By Sam OkaforStory text."
 * — which corrupts bylines, word counts, and every text heuristic downstream.
 * Injecting whitespace around block boundaries before parsing fixes all of them
 * at once.
 */
const BLOCK_TAG_RE =
  /<\/?(?:p|div|section|article|header|footer|nav|aside|main|h[1-6]|li|ul|ol|dl|dd|dt|table|thead|tbody|tr|td|th|blockquote|pre|br|hr|figure|figcaption|form|fieldset|label|address|option|caption)\b[^>]*>/gi;

export function addBlockSeparators(html: string): string {
  return html.replace(BLOCK_TAG_RE, (tag) => ` ${tag} `);
}

export interface PageDocument {
  /** Parsed tree, shared by every extractor. */
  $: Cheerio;
  /** Raw HTML exactly as fetched — used for byte size and snapshots. */
  html: string;
  /** Whitespace-normalised source that `$` was built from. Clones must use this. */
  parseHtml: string;
  /** Response URL — the base for resolving relative references. */
  url: string;
  /** `<base href>` if present, else `url`. */
  baseUrl: string;
  htmlSizeBytes: number;
}

function resolveBase($: Cheerio, url: string): string {
  const href = $('base[href]').first().attr('href');
  if (!href) return url;
  try {
    return new URL(href, url).toString();
  } catch {
    return url;
  }
}

export function parseDocument(html: string, url: string): PageDocument {
  const parseHtml = addBlockSeparators(html);
  const $ = cheerio.load(parseHtml);
  return {
    $,
    html,
    parseHtml,
    url,
    baseUrl: resolveBase($, url),
    // Measured on the original: the injected whitespace is ours, not the site's.
    htmlSizeBytes: Buffer.byteLength(html, 'utf8'),
  };
}

/** Collapse whitespace and trim — HTML text is full of layout newlines. */
export function normalizeText(value: string | undefined | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

/** Resolve a possibly-relative URL against the document base. Null if invalid. */
export function resolveUrl(doc: PageDocument, href: string | undefined | null): string | null {
  if (!href) return null;
  try {
    return new URL(href, doc.baseUrl).toString();
  } catch {
    return null;
  }
}

/** First non-empty attribute value for a selector. */
export function attr(doc: PageDocument, selector: string, name: string): string | null {
  const value = doc.$(selector).first().attr(name);
  const trimmed = normalizeText(value);
  return trimmed === '' ? null : trimmed;
}

/** Word count that matches how a human would count prose. */
export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

/** Sentence splitter good enough for readability scoring. */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z\p{Lu}])|(?<=[.!?])$/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
