import type { IssueTypeSeed } from './types.ts';

/**
 * Schema / structured data engine — 7 checks. Score bucket: CONTENT_SEO (20%).
 * Entity-level markup (Organization, sameAs) is scored by the GEO engine
 * instead, since its value is AI-visibility rather than rich results.
 */
export const SCHEMA_CHECKS: IssueTypeSeed[] = [
  {
    key: 'schema.jsonld.invalid',
    name: 'Invalid JSON-LD',
    category: 'SCHEMA',
    engine: 'schema',
    scope: 'PAGE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'MEDIUM',
    description:
      'A JSON-LD block fails to parse, or is missing a required @context or @type.',
    whyItMatters:
      'Malformed structured data is discarded silently. The page loses every rich result and entity signal the markup was meant to provide.',
    howToFix:
      'Fix the JSON syntax and ensure each block declares "@context": "https://schema.org" and a valid @type. Validate before shipping.',
    aiPromptKey: 'schema.repair',
    tags: ['structured-data'],
  },
  {
    key: 'schema.missing',
    name: 'No structured data',
    category: 'SCHEMA',
    engine: 'schema',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 6,
    effort: 'MEDIUM',
    description: 'The page contains no JSON-LD, Microdata, or RDFa markup.',
    whyItMatters:
      'Structured data is how a page states what it is rather than leaving engines to infer it. Without it the page is ineligible for every rich result and is weaker as an AI citation source.',
    howToFix:
      'Add JSON-LD matching the page type — Article, Product, LocalBusiness, FAQPage, or similar.',
    aiPromptKey: 'schema.generate',
    tags: ['structured-data'],
  },
  {
    key: 'schema.breadcrumb.missing',
    name: 'BreadcrumbList markup is missing',
    category: 'SCHEMA',
    engine: 'schema',
    scope: 'PAGE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 4,
    effort: 'LOW',
    description: 'Pages below the top level have no BreadcrumbList structured data.',
    whyItMatters:
      'Breadcrumb markup replaces the raw URL in search results with a readable hierarchy, and communicates site structure to crawlers.',
    howToFix: 'Add BreadcrumbList JSON-LD reflecting the visible breadcrumb trail, in order.',
    aiPromptKey: 'schema.breadcrumb',
    tags: ['structured-data', 'rich-results'],
  },
  {
    key: 'schema.article.incomplete',
    name: 'Article markup is incomplete',
    category: 'SCHEMA',
    engine: 'schema',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'MEDIUM',
    description:
      'Article or BlogPosting markup is missing recommended properties: headline, author, datePublished, dateModified, or image.',
    whyItMatters:
      'Incomplete Article markup forfeits rich result eligibility and strips the author and freshness signals that answer engines weigh most heavily.',
    howToFix:
      'Populate headline, author (as a Person or Organization node), datePublished, dateModified, and image.',
    thresholds: { requiredProps: ['headline', 'author', 'datePublished', 'dateModified', 'image'] },
    aiPromptKey: 'schema.article',
    tags: ['structured-data', 'eeat'],
  },
  {
    key: 'schema.product.incomplete',
    name: 'Product markup is incomplete',
    category: 'SCHEMA',
    engine: 'schema',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'MEDIUM',
    description:
      'Product markup is missing name, image, offers, price, priceCurrency, or availability.',
    whyItMatters:
      'Price and availability drive the product rich result. Missing them removes the listing from shopping surfaces and from AI shopping answers.',
    howToFix:
      'Add a complete Offer node with price, priceCurrency, and availability, and keep it in sync with the rendered page.',
    thresholds: { requiredProps: ['name', 'image', 'offers', 'price', 'priceCurrency', 'availability'] },
    aiPromptKey: 'schema.product',
    tags: ['structured-data', 'ecommerce'],
  },
  {
    key: 'schema.faq.missing',
    name: 'FAQPage markup is missing',
    category: 'SCHEMA',
    engine: 'schema',
    scope: 'PAGE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 4,
    effort: 'LOW',
    description: 'The page has a visible Q&A section but no FAQPage structured data.',
    whyItMatters:
      'FAQPage markup hands answer engines pre-segmented question-answer pairs, which is the cleanest possible format for extraction and citation.',
    howToFix:
      'Add FAQPage JSON-LD whose questions and answers match the visible content word for word.',
    aiPromptKey: 'schema.faq',
    tags: ['structured-data', 'aeo'],
  },
  {
    key: 'schema.duplicate-conflicting',
    name: 'Conflicting structured data blocks',
    category: 'SCHEMA',
    engine: 'schema',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 4,
    effort: 'MEDIUM',
    description:
      'Multiple blocks declare the same @type with contradictory values, often from a theme and a plugin both emitting markup.',
    whyItMatters:
      'Contradictory claims about the same entity make engines distrust all of the markup on the page rather than pick a side.',
    howToFix:
      'Consolidate to one authoritative block per entity type and disable the duplicate emitter.',
    tags: ['structured-data'],
  },
];
