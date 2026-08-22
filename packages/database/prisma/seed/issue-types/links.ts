import type { IssueTypeSeed } from './types.ts';

/** Internal links engine — 6 checks. Score bucket: TECHNICAL_SEO (25%). */
export const LINK_CHECKS: IssueTypeSeed[] = [
  {
    key: 'links.internal.broken',
    name: 'Broken internal links',
    category: 'INTERNAL_LINKS',
    engine: 'links',
    scope: 'PAGE',
    defaultSeverity: 'ERROR',
    weight: 8,
    effort: 'MEDIUM',
    description: 'The page links to internal URLs that return 4xx or 5xx.',
    whyItMatters:
      'Broken links dead-end users, waste crawl budget on failures, and discard the link equity the source page was passing.',
    howToFix:
      'Repoint each link to a live URL, or remove it. Fix the link at the source rather than adding a redirect for every occurrence.',
    tags: ['internal-links', 'crawlability'],
  },
  {
    key: 'links.orphan-page',
    name: 'Orphan page',
    category: 'INTERNAL_LINKS',
    engine: 'links',
    scope: 'PAGE',
    defaultSeverity: 'ERROR',
    weight: 6,
    effort: 'MEDIUM',
    description: 'The page is in the sitemap or was crawled but has zero inbound internal links.',
    whyItMatters:
      'With no internal links a page receives almost no crawl priority and no PageRank from the rest of the site, so it rarely ranks regardless of quality.',
    howToFix:
      'Link to the page from relevant hub pages, category listings, or related-content modules using descriptive anchors.',
    tags: ['internal-links', 'discoverability'],
  },
  {
    key: 'links.click-depth-excessive',
    name: 'Page is buried too deep',
    category: 'INTERNAL_LINKS',
    engine: 'links',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'MEDIUM',
    description: 'The page sits more than three clicks from the homepage.',
    whyItMatters:
      'Crawl frequency and inherited authority both fall sharply with click depth. Deep pages are crawled less often and refresh more slowly in the index.',
    howToFix:
      'Flatten the architecture with hub pages, improved category navigation, or contextual links from shallower pages.',
    thresholds: { maxDepth: 3 },
    tags: ['internal-links', 'architecture'],
  },
  {
    key: 'links.anchor.generic',
    name: 'Generic anchor text',
    category: 'INTERNAL_LINKS',
    engine: 'links',
    scope: 'PAGE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 3,
    effort: 'MEDIUM',
    description: 'Internal links use uninformative anchors such as "click here", "read more", or a bare URL.',
    whyItMatters:
      'Anchor text tells engines what the destination is about and is the only context screen-reader users get when tabbing through links.',
    howToFix: 'Replace generic anchors with a short phrase describing the destination page.',
    aiPromptKey: 'anchor-text.rewrite',
    tags: ['internal-links', 'accessibility'],
  },
  {
    key: 'links.external.broken',
    name: 'Broken external links',
    category: 'INTERNAL_LINKS',
    engine: 'links',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 4,
    effort: 'LOW',
    description: 'The page links to external URLs that return 4xx or 5xx.',
    whyItMatters:
      'Dead outbound links signal unmaintained content and undercut the citation value that answer engines weigh when judging trustworthiness.',
    howToFix: 'Update each link to the current URL, swap in an equivalent source, or remove it.',
    tags: ['external-links', 'maintenance'],
  },
  {
    key: 'links.internal.nofollow',
    name: 'Internal links marked nofollow',
    category: 'INTERNAL_LINKS',
    engine: 'links',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 3,
    effort: 'LOW',
    description: 'Internal links carry rel="nofollow".',
    whyItMatters:
      'Nofollow on internal links blocks signal flow between your own pages. It does not conserve crawl budget — that theory has not held since 2009.',
    howToFix: 'Remove rel="nofollow" from internal links. Use noindex on the destination if it should not rank.',
    tags: ['internal-links'],
  },
];
