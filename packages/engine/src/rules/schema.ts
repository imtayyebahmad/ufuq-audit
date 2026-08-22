import {
  fail,
  listThreshold,
  NOT_APPLICABLE,
  PASS,
  withIndexableHtml,
  type Rule,
  type SiteContext,
} from './types.ts';
import type { ExtractedPage } from '../extractors/page.ts';

/** Schema / structured data engine — 7 rules. Score bucket: CONTENT_SEO. */

/**
 * Does this page look editorial?
 *
 * Article markup is only *expected* where there is article-shaped content, so
 * this gate is what keeps `schema.article.incomplete` from firing on a pricing
 * page. Deliberately conservative: it requires an explicit signal, not a guess.
 */
function looksEditorial(page: ExtractedPage): boolean {
  if (page.schema.article !== null) return true;
  if (page.geo.publishedAt !== null || page.geo.modifiedAt !== null) return true;
  return page.geo.hasAuthorByline && page.record.wordCount >= 300;
}

function looksCommerce(page: ExtractedPage): boolean {
  return page.record.schemaTypes.some((t) => t.toLowerCase() === 'product');
}

export const SCHEMA_RULES: Rule[] = [
  {
    key: 'schema.jsonld.invalid',
    scope: 'PAGE',
    evaluate: (unit) => {
      if (unit.extracted === null) return NOT_APPLICABLE;
      // Only pages that actually ship JSON-LD can have invalid JSON-LD.
      if (!unit.extracted.schema.hasJsonLd) return NOT_APPLICABLE;
      return unit.extracted.schema.hasInvalidJsonLd
        ? fail({ errors: unit.extracted.schema.errors.slice(0, 5) })
        : PASS;
    },
  },

  {
    key: 'schema.missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        const { hasJsonLd, hasMicrodata, hasRdfa } = page.schema;
        return hasJsonLd || hasMicrodata || hasRdfa
          ? PASS
          : fail({ found: 'no JSON-LD, Microdata, or RDFa' });
      }),
  },

  {
    key: 'schema.breadcrumb.missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        // The homepage is the root of the hierarchy — no breadcrumb to declare.
        if (unit.crawl.depth <= 0) return NOT_APPLICABLE;
        return page.schema.breadcrumbCount > 0 ? PASS : fail({ found: 'no BreadcrumbList' });
      }),
  },

  {
    key: 'schema.article.incomplete',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        if (!looksEditorial(page)) return NOT_APPLICABLE;
        const required = listThreshold(site, 'schema.article.incomplete', 'requiredProps', [
          'headline', 'author', 'datePublished', 'dateModified', 'image',
        ]);
        if (page.schema.article === null) {
          return fail({ found: 'editorial page with no Article markup', missing: required });
        }
        const missing = page.schema.article.missingProps.filter((prop) => required.includes(prop));
        return missing.length === 0 ? PASS : fail({ missing });
      }),
  },

  {
    key: 'schema.product.incomplete',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        if (!looksCommerce(page)) return NOT_APPLICABLE;
        const required = listThreshold(site, 'schema.product.incomplete', 'requiredProps', [
          'name', 'image', 'offers', 'price', 'priceCurrency', 'availability',
        ]);
        const node = page.schema.nodes.find((n) =>
          (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]).some(
            (t) => typeof t === 'string' && t.toLowerCase() === 'product',
          ),
        );
        if (!node) return NOT_APPLICABLE;
        const present = new Set(collectKeys(node));
        const missing = required.filter((prop) => !present.has(prop));
        return missing.length === 0 ? PASS : fail({ missing });
      }),
  },

  {
    key: 'schema.faq.missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        // Only pages that already show a Q&A section are expected to mark it up.
        if (!page.aeo.hasFaqSection) return NOT_APPLICABLE;
        return page.record.hasFaqSchema
          ? PASS
          : fail({ found: 'visible Q&A with no FAQPage markup', questions: page.aeo.questionHeadings });
      }),
  },

  {
    key: 'schema.duplicate-conflicting',
    scope: 'PAGE',
    evaluate: (unit) => {
      if (unit.extracted === null) return NOT_APPLICABLE;
      if (unit.extracted.schema.blocks.length < 2) return NOT_APPLICABLE;
      const conflicts = unit.extracted.schema.conflictingTypes;
      return conflicts.length === 0 ? PASS : fail({ conflictingTypes: conflicts });
    },
  },
];

/** Property names on a node, including one level of nested offer objects. */
function collectKeys(node: Record<string, unknown>): string[] {
  const keys = Object.keys(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'offers' && value !== null && typeof value === 'object') {
      const offers = Array.isArray(value) ? value : [value];
      for (const offer of offers) {
        if (offer !== null && typeof offer === 'object') keys.push(...Object.keys(offer));
      }
    }
  }
  return keys;
}

export type { SiteContext };
