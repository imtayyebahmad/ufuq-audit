import {
  fail,
  NOT_APPLICABLE,
  numericThreshold,
  PASS,
  withIndexableHtml,
  type PageUnit,
  type Rule,
  type SiteContext,
} from './types.ts';

/** Content SEO engine — 15 rules. */

/**
 * Duplicate checks compare a page against the rest of the site, so the group
 * membership is computed once in `finalizeSiteWide` and looked up here.
 */
function inDuplicateGroup(groups: string[][], url: string): string[] | null {
  return groups.find((group) => group.includes(url)) ?? null;
}

/** Non-indexable pages are excluded: their metadata cannot affect search. */
function live(unit: PageUnit): boolean {
  return unit.extracted !== null && unit.crawl.httpStatus === 200;
}

export const CONTENT_RULES: Rule[] = [
  {
    key: 'content.title.missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      live(unit)
        ? unit.extracted!.record.title === null
          ? fail({ found: 'no <title>' })
          : PASS
        : NOT_APPLICABLE,
  },

  {
    key: 'content.title.duplicate',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (!live(unit) || unit.extracted!.record.title === null) return NOT_APPLICABLE;
      const group = inDuplicateGroup(site.siteWide.duplicateTitleGroups, unit.url);
      return group === null ? PASS : fail({ title: unit.extracted!.record.title, sharedWith: group.filter((u) => u !== unit.url).slice(0, 5) });
    },
  },

  {
    key: 'content.title.length',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (!live(unit)) return NOT_APPLICABLE;
      const length = unit.extracted!.record.titleLength;
      // A missing title is its own CRITICAL finding; flagging it twice would
      // double-count the same defect in the score.
      if (length === null) return NOT_APPLICABLE;
      const min = numericThreshold(site, 'content.title.length', 'minChars', 30);
      const max = numericThreshold(site, 'content.title.length', 'maxChars', 60);
      return length >= min && length <= max ? PASS : fail({ found: length, min, max });
    },
  },

  {
    key: 'content.meta.missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      live(unit)
        ? unit.extracted!.record.metaDescription === null
          ? fail({ found: 'no meta description' })
          : PASS
        : NOT_APPLICABLE,
  },

  {
    key: 'content.meta.duplicate',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (!live(unit) || unit.extracted!.record.metaDescription === null) return NOT_APPLICABLE;
      const group = inDuplicateGroup(site.siteWide.duplicateDescriptionGroups, unit.url);
      return group === null ? PASS : fail({ sharedWith: group.filter((u) => u !== unit.url).slice(0, 5) });
    },
  },

  {
    key: 'content.meta.length',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (!live(unit)) return NOT_APPLICABLE;
      const length = unit.extracted!.record.metaDescriptionLength;
      if (length === null) return NOT_APPLICABLE;
      const min = numericThreshold(site, 'content.meta.length', 'minChars', 70);
      const max = numericThreshold(site, 'content.meta.length', 'maxChars', 160);
      return length >= min && length <= max ? PASS : fail({ found: length, min, max });
    },
  },

  {
    key: 'content.h1.missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      live(unit) ? (unit.extracted!.headings.h1Count === 0 ? fail({ found: 0, expected: 1 }) : PASS) : NOT_APPLICABLE,
  },

  {
    key: 'content.h1.multiple',
    scope: 'PAGE',
    evaluate: (unit) => {
      if (!live(unit)) return NOT_APPLICABLE;
      const count = unit.extracted!.headings.h1Count;
      if (count === 0) return NOT_APPLICABLE; // covered by content.h1.missing
      return count === 1 ? PASS : fail({ found: count, expected: 1, headings: unit.extracted!.record.h1s });
    },
  },

  {
    key: 'content.heading.hierarchy-broken',
    scope: 'PAGE',
    evaluate: (unit) => {
      if (!live(unit)) return NOT_APPLICABLE;
      const { hasBrokenHierarchy, hierarchyViolations, totalHeadings } = unit.extracted!.headings;
      if (totalHeadings < 2) return NOT_APPLICABLE;
      return hasBrokenHierarchy ? fail({ violations: hierarchyViolations.slice(0, 5) }) : PASS;
    },
  },

  {
    key: 'content.image.alt-missing',
    scope: 'PAGE',
    evaluate: (unit) => {
      if (!live(unit)) return NOT_APPLICABLE;
      const { imagesTotal, imagesMissingAlt } = unit.extracted!.record;
      if (imagesTotal === 0) return NOT_APPLICABLE;
      return imagesMissingAlt === 0 ? PASS : fail({ missing: imagesMissingAlt, total: imagesTotal });
    },
  },

  {
    key: 'content.thin',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        const min = numericThreshold(site, 'content.thin', 'minWords', 300);
        return page.record.wordCount >= min ? PASS : fail({ found: page.record.wordCount, min });
      }),
  },

  {
    key: 'content.duplicate',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (!live(unit)) return NOT_APPLICABLE;
      const group = inDuplicateGroup(site.siteWide.duplicateContentGroups, unit.url);
      return group === null ? PASS : fail({ sharedWith: group.filter((u) => u !== unit.url).slice(0, 5) });
    },
  },

  {
    key: 'content.lang-missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      live(unit) ? (unit.extracted!.record.langAttr === null ? fail({ found: 'no lang attribute' }) : PASS) : NOT_APPLICABLE,
  },

  {
    key: 'content.opengraph.incomplete',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        const og = page.record.ogTags;
        const missing: string[] = [];
        if (!og.title) missing.push('og:title');
        if (!og.description) missing.push('og:description');
        if (!og.image) missing.push('og:image');
        if (!page.record.twitterTags.card) missing.push('twitter:card');
        return missing.length === 0 ? PASS : fail({ missing });
      }),
  },

  {
    key: 'content.readability-poor',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        const score = page.record.readabilityScore;
        // Readability is meaningless on very short copy — thin content is a
        // separate finding, and scoring three sentences would be noise.
        if (score === null || page.record.wordCount < 150) return NOT_APPLICABLE;
        const min = numericThreshold(site, 'content.readability-poor', 'minFleschScore', 50);
        return score >= min ? PASS : fail({ found: score, min, band: page.readability.band });
      }),
  },
];

export type { SiteContext };
