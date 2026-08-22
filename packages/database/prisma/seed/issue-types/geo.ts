import type { IssueTypeSeed } from './types.ts';

/**
 * GEO engine — 12 checks. Score bucket: GEO (15%).
 *
 * Two distinct concerns: can AI crawlers reach the site at all (access), and
 * once there, is the brand a resolvable, trustworthy entity worth citing
 * (identity + E-E-A-T). Access failures are CRITICAL because nothing else in
 * this bucket matters if the crawler is turned away at robots.txt.
 */
export const GEO_CHECKS: IssueTypeSeed[] = [
  {
    key: 'geo.crawler.gptbot-blocked',
    name: 'GPTBot is blocked',
    category: 'GEO',
    engine: 'geo',
    scope: 'SITE',
    defaultSeverity: 'CRITICAL',
    weight: 9,
    effort: 'LOW',
    description: 'robots.txt disallows OpenAI GPTBot from crawling the site.',
    whyItMatters:
      'GPTBot builds the corpus behind ChatGPT. Blocking it removes the site from consideration across one of the largest answer surfaces in existence.',
    howToFix:
      'Add a "User-agent: GPTBot" group with "Allow: /" in robots.txt, or remove the existing Disallow rule.',
    tags: ['ai-crawlers', 'critical', 'openai'],
  },
  {
    key: 'geo.crawler.claudebot-blocked',
    name: 'ClaudeBot is blocked',
    category: 'GEO',
    engine: 'geo',
    scope: 'SITE',
    defaultSeverity: 'CRITICAL',
    weight: 9,
    effort: 'LOW',
    description: 'robots.txt disallows ClaudeBot or anthropic-ai from crawling the site.',
    whyItMatters:
      'ClaudeBot feeds Claude, whose responses increasingly carry inline citations. A block forfeits both training presence and cited-source visibility.',
    howToFix: 'Add a "User-agent: ClaudeBot" group with "Allow: /" in robots.txt.',
    tags: ['ai-crawlers', 'critical', 'anthropic'],
  },
  {
    key: 'geo.crawler.oai-searchbot-blocked',
    name: 'OAI-SearchBot is blocked',
    category: 'GEO',
    engine: 'geo',
    scope: 'SITE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'LOW',
    description: 'robots.txt disallows OAI-SearchBot.',
    whyItMatters:
      'OAI-SearchBot powers live retrieval and citation in ChatGPT search — a separate agent from GPTBot. Allowing one and not the other is a common, costly mistake.',
    howToFix: 'Add a "User-agent: OAI-SearchBot" group with "Allow: /".',
    tags: ['ai-crawlers', 'openai'],
  },
  {
    key: 'geo.crawler.perplexitybot-blocked',
    name: 'PerplexityBot is blocked',
    category: 'GEO',
    engine: 'geo',
    scope: 'SITE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'LOW',
    description: 'robots.txt disallows PerplexityBot.',
    whyItMatters:
      'Perplexity is citation-first: nearly every answer links its sources. Being blocked means never appearing in that citation list.',
    howToFix: 'Add a "User-agent: PerplexityBot" group with "Allow: /".',
    tags: ['ai-crawlers', 'perplexity'],
  },
  {
    key: 'geo.crawler.google-extended-blocked',
    name: 'Google-Extended is blocked',
    category: 'GEO',
    engine: 'geo',
    scope: 'SITE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'LOW',
    description: 'robots.txt disallows Google-Extended.',
    whyItMatters:
      'Google-Extended governs use in Gemini and AI Overviews. It is separate from Googlebot, so blocking it costs AI visibility without affecting classic rankings — often unintentionally.',
    howToFix:
      'Add a "User-agent: Google-Extended" group with "Allow: /" if you want presence in AI Overviews.',
    tags: ['ai-crawlers', 'google'],
  },
  {
    key: 'geo.llms-txt.missing',
    name: 'llms.txt is missing',
    category: 'GEO',
    engine: 'geo',
    scope: 'SITE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 4,
    effort: 'LOW',
    description: 'No /llms.txt file is published at the site root.',
    whyItMatters:
      'llms.txt is an emerging convention offering LLMs a curated, markdown map of your most important content instead of leaving them to infer it from navigation.',
    howToFix:
      'Publish /llms.txt with a short site description and linked sections pointing at your canonical reference pages.',
    aiPromptKey: 'geo.llms-txt',
    tags: ['ai-crawlers', 'emerging'],
  },
  {
    key: 'geo.entity.organization-schema-missing',
    name: 'Organization schema is missing',
    category: 'GEO',
    engine: 'geo',
    scope: 'SITE',
    defaultSeverity: 'ERROR',
    weight: 8,
    effort: 'LOW',
    description: 'No Organization or LocalBusiness JSON-LD is published on the homepage.',
    whyItMatters:
      'Organization markup is how a brand becomes a resolvable entity rather than a string. Without it, models cannot reliably connect your content to your brand or disambiguate you from similarly named companies.',
    howToFix:
      'Add Organization JSON-LD on the homepage with name, url, logo, description, and sameAs links.',
    aiPromptKey: 'geo.organization-schema',
    tags: ['entity', 'structured-data'],
  },
  {
    key: 'geo.entity.sameas-missing',
    name: 'No sameAs entity links',
    category: 'GEO',
    engine: 'geo',
    scope: 'SITE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'LOW',
    description: 'Organization schema has no sameAs array linking to authoritative profiles.',
    whyItMatters:
      'sameAs is the explicit join between your site and your Wikipedia, Crunchbase, LinkedIn, and social identities — the corroboration that turns a name into a known entity.',
    howToFix:
      'Add a sameAs array listing your official profiles, and any Wikipedia or Wikidata entry.',
    thresholds: { minSameAsLinks: 3 },
    tags: ['entity', 'structured-data'],
  },
  {
    key: 'geo.eeat.author-missing',
    name: 'Content has no identified author',
    category: 'GEO',
    engine: 'geo',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 6,
    effort: 'HIGH',
    description:
      'Editorial pages carry no author byline, author schema, or link to an author bio.',
    whyItMatters:
      'Attributed content carries measurably more weight in E-E-A-T assessment. Anonymous content is discounted, especially on health, finance, and legal topics.',
    howToFix:
      'Add a visible byline linking to an author page with credentials, and matching author markup in the Article schema.',
    tags: ['eeat', 'authorship'],
  },
  {
    key: 'geo.eeat.no-trust-pages',
    name: 'Missing trust pages',
    category: 'GEO',
    engine: 'geo',
    scope: 'SITE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'MEDIUM',
    description: 'The site lacks discoverable About, Contact, or Privacy Policy pages.',
    whyItMatters:
      'These pages are baseline legitimacy signals for both quality raters and models assessing whether a source is a real, accountable organisation.',
    howToFix:
      'Publish About, Contact (with a real address or phone), and Privacy Policy pages, linked site-wide from the footer.',
    thresholds: { requiredPages: ['about', 'contact', 'privacy'] },
    tags: ['eeat', 'trust'],
  },
  {
    key: 'geo.freshness.stale',
    name: 'Content is stale',
    category: 'GEO',
    engine: 'geo',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'HIGH',
    description: 'The page has no dateModified, or was last updated more than 24 months ago.',
    whyItMatters:
      'Recency is weighted heavily when models choose between competing sources, particularly for anything technical, statistical, or regulatory.',
    howToFix:
      'Review and refresh the content, then update both the visible date and dateModified in the schema. Do not bump the date without changing anything.',
    thresholds: { maxAgeMonths: 24 },
    tags: ['freshness', 'eeat'],
  },
  {
    key: 'geo.citation.no-statistics',
    name: 'No citable data points',
    category: 'GEO',
    engine: 'geo',
    scope: 'PAGE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 4,
    effort: 'HIGH',
    description:
      'The page contains no statistics, dated figures, or original data another source could cite.',
    whyItMatters:
      'Generative engines cite pages that supply specific, attributable facts. Purely descriptive content gets summarised without attribution.',
    howToFix:
      'Add concrete figures, original research, or benchmark data with clear dates and methodology.',
    tags: ['citations', 'content-quality'],
  },
];
