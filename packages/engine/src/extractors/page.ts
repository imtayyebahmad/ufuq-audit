import { normalizeAndHash, urlHash } from '../crawler/normalize.ts';
import type { CrawledPage } from '../crawler/crawl.ts';
import type { RedirectHop } from '../crawler/fetcher.ts';
import { extractAeoSignals, type AeoSignals } from './aeo-signals.ts';
import { extractContent, type ContentExtract } from './content.ts';
import { extractGeoSignals, type GeoSignals } from './geo-signals.ts';
import { extractHeadings, type HeadingsExtract } from './headings.ts';
import { extractImages, type ImagesExtract } from './images.ts';
import { extractPageLinks, type LinksExtract } from './links.ts';
import { extractMeta, resolveIndexability, type MetaExtract } from './meta.ts';
import { parseDocument } from './parse.ts';
import { analyseReadability, type ReadabilityExtract } from './readability.ts';
import { extractSchema, type SchemaExtract } from './schema-org.ts';

/**
 * Crawl result -> `AuditPage`.
 *
 * Field-for-field with the Prisma `AuditPage` model, so the M5 persistence step
 * is a straight `createMany` with no mapping layer. The rich sub-extracts are
 * kept alongside it: the rule engine needs the detail (which images, which
 * headings), while the database row only needs the counts.
 */

export interface AuditPageRecord {
  // ---- identity ----
  url: string;
  urlHash: string;
  path: string;

  // ---- response ----
  httpStatus: number;
  statusChain: number[];
  contentType: string | null;
  renderMode: 'STATIC' | 'JS_RENDERED';
  depth: number;
  responseTimeMs: number | null;
  htmlSizeBytes: number;

  // ---- indexability ----
  canonicalUrl: string | null;
  isSelfCanonical: boolean | null;
  isIndexable: boolean;
  indexabilityReason: string | null;
  metaRobots: string | null;
  xRobotsTag: string | null;

  // ---- content ----
  title: string | null;
  titleLength: number | null;
  metaDescription: string | null;
  metaDescriptionLength: number | null;
  h1s: string[];
  h2s: string[];
  headingOutline: HeadingsExtract['outline'];
  wordCount: number;
  textToHtmlRatio: number;
  readabilityScore: number | null;
  langAttr: string | null;
  hreflang: MetaExtract['hreflang'];
  contentHash: string;

  // ---- social / structured data ----
  ogTags: MetaExtract['ogTags'];
  twitterTags: MetaExtract['twitterTags'];
  schemaTypes: string[];
  schemaJson: unknown[];
  schemaValid: boolean;
  schemaErrors: SchemaExtract['errors'];

  // ---- media & links ----
  imagesTotal: number;
  imagesMissingAlt: number;
  imagesOversized: number;
  internalLinksOut: number;
  externalLinksOut: number;
  internalLinksIn: number;
  brokenLinksOut: number;
  nofollowLinksOut: number;
  isOrphan: boolean;

  // ---- AEO / GEO ----
  questionHeadings: number;
  hasFaqSection: boolean;
  hasFaqSchema: boolean;
  definitionBlocks: number;
  listBlocks: number;
  tableBlocks: number;
  answerReadyBlocks: AeoSignals['answerReadyBlocks'];
  citationPassages: number;
  statisticsCount: number;
  hasAuthorByline: boolean;
  publishedAt: Date | null;
  modifiedAt: Date | null;

  // ---- scores (filled by M5) ----
  pageScore: number | null;
  aeoScore: number | null;
  geoScore: number | null;

  // ---- artefacts (filled by M5) ----
  htmlSnapshotKey: string | null;
  screenshotKey: string | null;
}

/** Everything the rule engine needs that does not belong in a database column. */
export interface ExtractedPage {
  record: AuditPageRecord;
  /** Raw HTML as fetched — needed for head analysis and snapshot storage. */
  html: string;
  meta: MetaExtract;
  headings: HeadingsExtract;
  content: ContentExtract;
  readability: ReadabilityExtract;
  images: ImagesExtract;
  links: LinksExtract;
  schema: SchemaExtract;
  aeo: AeoSignals;
  geo: GeoSignals;
  redirectChain: RedirectHop[];
}

export interface ExtractPageInput {
  url: string;
  finalUrl?: string;
  html: string;
  httpStatus: number;
  statusChain?: number[];
  contentType?: string | null;
  xRobotsTag?: string | null;
  depth?: number;
  responseTimeMs?: number | null;
  renderMode?: 'STATIC' | 'JS_RENDERED';
  redirectChain?: RedirectHop[];
  /** Site origin, for internal-vs-external link classification. */
  siteUrl: string;
  now?: Date;
}

export function extractPage(input: ExtractPageInput): ExtractedPage {
  const pageUrl = input.finalUrl ?? input.url;
  const doc = parseDocument(input.html, pageUrl);

  const meta = extractMeta(doc);
  const headings = extractHeadings(doc);
  const content = extractContent(doc);
  const readability = analyseReadability(content.mainText);
  const images = extractImages(doc);
  const links = extractPageLinks(doc, input.siteUrl);
  const schema = extractSchema(doc);
  const aeo = extractAeoSignals(doc, headings, content, schema);
  const geo = extractGeoSignals(doc, schema, input.now);

  const indexability = resolveIndexability(
    meta.metaRobots,
    input.xRobotsTag ?? null,
    input.httpStatus,
    meta.canonicalUrl,
    pageUrl,
  );

  const normalized = normalizeAndHash(input.url);

  const record: AuditPageRecord = {
    url: input.url,
    urlHash: normalized?.hash ?? urlHash(input.url),
    path: safePath(input.url),

    httpStatus: input.httpStatus,
    statusChain: input.statusChain ?? [input.httpStatus],
    contentType: input.contentType ?? null,
    renderMode: input.renderMode ?? 'STATIC',
    depth: input.depth ?? 0,
    responseTimeMs: input.responseTimeMs ?? null,
    htmlSizeBytes: doc.htmlSizeBytes,

    canonicalUrl: meta.canonicalUrl,
    isSelfCanonical: meta.isSelfCanonical,
    isIndexable: indexability.isIndexable,
    indexabilityReason: indexability.reason,
    metaRobots: meta.metaRobots,
    xRobotsTag: input.xRobotsTag ?? null,

    title: meta.title,
    titleLength: meta.titleLength,
    metaDescription: meta.metaDescription,
    metaDescriptionLength: meta.metaDescriptionLength,
    h1s: headings.h1s,
    h2s: headings.h2s,
    headingOutline: headings.outline,
    wordCount: content.wordCount,
    textToHtmlRatio: Math.round(content.textToHtmlRatio * 10000) / 10000,
    readabilityScore: readability.fleschReadingEase,
    langAttr: meta.langAttr,
    hreflang: meta.hreflang,
    contentHash: content.contentHash,

    ogTags: meta.ogTags,
    twitterTags: meta.twitterTags,
    schemaTypes: schema.schemaTypes,
    schemaJson: schema.blocks.map((b) => b.parsed),
    schemaValid: !schema.hasInvalidJsonLd,
    schemaErrors: schema.errors,

    imagesTotal: images.imagesTotal,
    imagesMissingAlt: images.imagesMissingAlt,
    imagesOversized: images.imagesLegacyFormat,
    internalLinksOut: links.internalLinksOut,
    externalLinksOut: links.externalLinksOut,
    // Cross-page facts: only knowable once every page is extracted.
    internalLinksIn: 0,
    brokenLinksOut: 0,
    nofollowLinksOut: links.nofollowLinksOut,
    isOrphan: false,

    questionHeadings: headings.questionHeadingCount,
    hasFaqSection: aeo.hasFaqSection,
    hasFaqSchema: aeo.hasFaqSchema,
    definitionBlocks: aeo.definitionBlocks,
    listBlocks: aeo.listBlocks,
    tableBlocks: aeo.tableBlocks,
    answerReadyBlocks: aeo.answerReadyBlocks,
    citationPassages: aeo.citationPassages,
    statisticsCount: aeo.statisticsCount,
    hasAuthorByline: geo.hasAuthorByline,
    publishedAt: geo.publishedAt,
    modifiedAt: geo.modifiedAt,

    pageScore: null,
    aeoScore: null,
    geoScore: null,
    htmlSnapshotKey: null,
    screenshotKey: null,
  };

  return { record, html: input.html, meta, headings, content, readability, images, links, schema, aeo, geo, redirectChain: input.redirectChain ?? [] };
}

/** Extract every crawled page that returned HTML. */
export function extractPages(
  pages: readonly CrawledPage[],
  siteUrl: string,
  now?: Date,
): ExtractedPage[] {
  const out: ExtractedPage[] = [];
  for (const page of pages) {
    if (page.html === null) continue;
    out.push(
      extractPage({
        url: page.url,
        finalUrl: page.finalUrl,
        html: page.html,
        httpStatus: page.status ?? 0,
        contentType: page.contentType,
        xRobotsTag: page.xRobotsTag,
        depth: page.depth,
        responseTimeMs: page.responseTimeMs,
        redirectChain: page.redirectChain,
        // Carried through so the report can say which pages needed a browser.
        renderMode: page.renderMode,
        siteUrl,
        now,
      }),
    );
  }
  return out;
}

export interface SiteWideResult {
  duplicateContentGroups: string[][];
  duplicateTitleGroups: string[][];
  duplicateDescriptionGroups: string[][];
  orphanUrls: string[];
  brokenLinkTargets: string[];
}

/**
 * Cross-page pass: inbound links, orphans, broken internal links, duplicates.
 *
 * These are graph properties, not page properties. Computing them per page
 * during extraction would give order-dependent answers — the same class of bug
 * that made incremental click depth wrong in M2.
 *
 * Mutates each `record` in place so the caller can persist the finished rows.
 */
export function finalizeSiteWide(
  extracted: readonly ExtractedPage[],
  statusByUrl: ReadonlyMap<string, number>,
): SiteWideResult {
  const byHash = new Map(extracted.map((p) => [p.record.urlHash, p]));
  const inbound = new Map<string, number>();
  const brokenTargets = new Set<string>();

  for (const page of extracted) {
    for (const target of page.links.uniqueInternalTargets) {
      const normalized = normalizeAndHash(target);
      if (!normalized) continue;

      // Self-links do not make a page non-orphaned.
      if (normalized.hash !== page.record.urlHash) {
        inbound.set(normalized.hash, (inbound.get(normalized.hash) ?? 0) + 1);
      }

      const status = statusByUrl.get(normalized.url);
      if (status !== undefined && (status >= 400 || status === 0)) {
        brokenTargets.add(normalized.url);
        page.record.brokenLinksOut++;
      }
    }
  }

  for (const page of extracted) {
    page.record.internalLinksIn = inbound.get(page.record.urlHash) ?? 0;
    // Depth 0 is the entry point; it is never an orphan even with no inbound links.
    page.record.isOrphan = page.record.internalLinksIn === 0 && page.record.depth !== 0;
  }

  return {
    duplicateContentGroups: groupBy(extracted, (p) => p.record.contentHash),
    duplicateTitleGroups: groupBy(extracted, (p) => (p.record.title ?? '').toLowerCase() || null),
    duplicateDescriptionGroups: groupBy(extracted, (p) => (p.record.metaDescription ?? '').toLowerCase() || null),
    orphanUrls: extracted.filter((p) => p.record.isOrphan).map((p) => p.record.url),
    brokenLinkTargets: [...brokenTargets],
  };
}

function groupBy(
  pages: readonly ExtractedPage[],
  key: (page: ExtractedPage) => string | null,
): string[][] {
  const groups = new Map<string, string[]>();
  for (const page of pages) {
    const value = key(page);
    if (value === null) continue;
    const list = groups.get(value) ?? [];
    list.push(page.record.url);
    groups.set(value, list);
  }
  return [...groups.values()].filter((urls) => urls.length > 1);
}

function safePath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}
