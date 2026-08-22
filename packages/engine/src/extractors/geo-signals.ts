import { normalizeText, type PageDocument } from './parse.ts';
import type { SchemaExtract } from './schema-org.ts';

/**
 * GEO signals — is this page attributable, current, and citable?
 *
 * Complements the site-level GEO checks (AI crawler access, entity clarity),
 * which are evaluated from robots.txt and the homepage rather than per page.
 */

export interface GeoSignals {
  hasAuthorByline: boolean;
  authorName: string | null;
  /** Byline links to a bio page — stronger than a bare name. */
  hasAuthorLink: boolean;
  hasAuthorSchema: boolean;
  publishedAt: Date | null;
  modifiedAt: Date | null;
  ageMonths: number | null;
  hasOrganizationSchema: boolean;
  sameAsCount: number;
  /** Visible dates anywhere on the page, even without markup. */
  hasVisibleDate: boolean;
}

const AUTHOR_SELECTORS = [
  '[rel="author"]',
  '[itemprop="author"]',
  '.author',
  '.byline',
  '.post-author',
  '.entry-author',
  '[class*="author-name"]',
  'address[class*="author"]',
];

/**
 * Byline matched against a single element's text, anchored at both ends.
 * Scanning concatenated body text instead lets the match run past the byline
 * into the next block (\"By Sam Okafor\" + \"Story text.\" -> \"Sam Okafor Story\").
 */
const BYLINE_ELEMENT =
  /^(?:written\s+by|authored\s+by|posted\s+by|by)\s+([\p{Lu}][\p{L}'’.-]+(?:\s+[\p{Lu}][\p{L}'’.-]+){0,2})\s*(?:[|·,–—-]\s*.*)?$/iu;

/** Elements small enough to plausibly be a byline. */
const BYLINE_CONTAINERS = 'p, span, div, address, li, small, em, strong';
const VISIBLE_DATE =
  /\b(\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2})\b/i;

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function extractGeoSignals(
  doc: PageDocument,
  schema: SchemaExtract,
  now: Date = new Date(),
): GeoSignals {
  const { $ } = doc;

  let authorName: string | null = schema.article?.author ?? null;
  let hasAuthorLink = false;

  for (const selector of AUTHOR_SELECTORS) {
    const el = $(selector).first();
    if (el.length === 0) continue;
    const text = normalizeText(el.text());
    if (text) {
      authorName ??= text;
      hasAuthorLink = hasAuthorLink || el.is('a') || el.find('a').length > 0;
    }
  }

  // Fall back to a visible "By Name" byline with no markup at all — extremely
  // common on older sites, and still a real attribution signal.
  if (authorName === null) {
    let found: string | null = null;
    $(BYLINE_CONTAINERS).slice(0, 60).each((_, el) => {
      if (found !== null) return;
      const text = normalizeText($(el).text());
      if (!text || text.length > 80) return;
      const match = text.match(BYLINE_ELEMENT);
      if (match?.[1]) found = normalizeText(match[1]);
    });
    authorName = found;
  }

  const publishedAt =
    parseDate(schema.article?.datePublished) ??
    parseDate($('meta[property="article:published_time"]').attr('content')) ??
    parseDate($('time[datetime][itemprop="datePublished"]').attr('datetime'));

  const modifiedAt =
    parseDate(schema.article?.dateModified) ??
    parseDate($('meta[property="article:modified_time"]').attr('content')) ??
    parseDate($('time[datetime][itemprop="dateModified"]').attr('datetime'));

  const reference = modifiedAt ?? publishedAt;
  const ageMonths =
    reference === null ? null : Math.max(0, (now.getTime() - reference.getTime()) / (1000 * 60 * 60 * 24 * 30.44));

  return {
    hasAuthorByline: authorName !== null,
    authorName,
    hasAuthorLink,
    hasAuthorSchema: schema.article?.author != null,
    publishedAt,
    modifiedAt,
    ageMonths: ageMonths === null ? null : Math.round(ageMonths * 10) / 10,
    hasOrganizationSchema: schema.organization !== null,
    sameAsCount: schema.organization?.sameAs.length ?? 0,
    hasVisibleDate: VISIBLE_DATE.test(normalizeText($('body').text()).slice(0, 5000)),
  };
}
