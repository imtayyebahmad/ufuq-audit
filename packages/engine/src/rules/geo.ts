import {
  fail,
  listThreshold,
  NOT_APPLICABLE,
  numericThreshold,
  PASS,
  withIndexableHtml,
  type Rule,
  type SiteContext,
} from './types.ts';
import type { ExtractedPage } from '../extractors/page.ts';

/**
 * GEO engine — 12 rules.
 *
 * Two concerns: can AI crawlers reach the site at all, and once there, is the
 * brand a resolvable, trustworthy entity worth citing. The access rules are
 * CRITICAL because nothing else in this bucket matters if the crawler is turned
 * away at robots.txt.
 */

/** Shared implementation for the five per-bot access checks. */
function crawlerRule(key: string, token: string): Rule {
  return {
    key,
    scope: 'SITE',
    evaluate: (site) => {
      const verdict = site.aiCrawlers.find((bot) => bot.token === token);
      if (!verdict) return NOT_APPLICABLE;
      return verdict.allowed
        ? PASS
        : fail({ userAgent: token, operator: verdict.operator, surface: verdict.surface, explicit: verdict.explicit });
    },
  };
}

/** Editorial pages are the ones where authorship is an E-E-A-T signal. */
function isEditorial(page: ExtractedPage): boolean {
  if (page.schema.article !== null) return true;
  if (page.geo.publishedAt !== null || page.geo.modifiedAt !== null) return true;
  return page.record.wordCount >= 500;
}

export const GEO_RULES: Rule[] = [
  crawlerRule('geo.crawler.gptbot-blocked', 'GPTBot'),
  crawlerRule('geo.crawler.claudebot-blocked', 'ClaudeBot'),
  crawlerRule('geo.crawler.oai-searchbot-blocked', 'OAI-SearchBot'),
  crawlerRule('geo.crawler.perplexitybot-blocked', 'PerplexityBot'),
  crawlerRule('geo.crawler.google-extended-blocked', 'Google-Extended'),

  {
    key: 'geo.llms-txt.missing',
    scope: 'SITE',
    evaluate: (site) =>
      site.probes.llmsTxtPresent ? PASS : fail({ found: 'no /llms.txt', expected: 'a curated markdown map' }),
  },

  {
    key: 'geo.entity.organization-schema-missing',
    scope: 'SITE',
    evaluate: (site) => {
      // Evaluated on the homepage: that is where an Organization node belongs,
      // and where every consumer of the markup looks for it.
      const homepage = site.pages.find((p) => p.record.depth === 0);
      if (!homepage) return NOT_APPLICABLE;
      return homepage.schema.organization !== null
        ? PASS
        : fail({ found: homepage.record.schemaTypes, expected: 'Organization or LocalBusiness' });
    },
  },

  {
    key: 'geo.entity.sameas-missing',
    scope: 'SITE',
    evaluate: (site) => {
      const homepage = site.pages.find((p) => p.record.depth === 0);
      // Without Organization markup there is no sameAs to be missing from; the
      // organization-schema check owns that failure.
      if (!homepage || homepage.schema.organization === null) return NOT_APPLICABLE;
      const min = numericThreshold(site, 'geo.entity.sameas-missing', 'minSameAsLinks', 3);
      const count = homepage.schema.organization.sameAs.length;
      return count >= min ? PASS : fail({ found: count, min });
    },
  },

  {
    key: 'geo.eeat.author-missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        if (!isEditorial(page)) return NOT_APPLICABLE;
        return page.record.hasAuthorByline
          ? PASS
          : fail({ found: 'no byline, author schema, or bio link' });
      }),
  },

  {
    key: 'geo.eeat.no-trust-pages',
    scope: 'SITE',
    evaluate: (site) => {
      const required = listThreshold(site, 'geo.eeat.no-trust-pages', 'requiredPages', ['about', 'contact', 'privacy']);
      const paths = site.units.map((u) => {
        try {
          return new URL(u.url).pathname.toLowerCase();
        } catch {
          return '';
        }
      });
      const missing = required.filter((name) => !paths.some((path) => path.includes(name)));
      return missing.length === 0 ? PASS : fail({ missing, expected: required });
    },
  },

  {
    key: 'geo.freshness.stale',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        if (!isEditorial(page)) return NOT_APPLICABLE;
        const maxAge = numericThreshold(site, 'geo.freshness.stale', 'maxAgeMonths', 24);
        const age = page.geo.ageMonths;
        // No date at all is itself the failure: recency cannot be established.
        if (age === null) return fail({ found: 'no dateModified or datePublished', maxAgeMonths: maxAge });
        return age <= maxAge ? PASS : fail({ ageMonths: age, maxAgeMonths: maxAge });
      }),
  },

  {
    key: 'geo.citation.no-statistics',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        if (page.record.wordCount < 500) return NOT_APPLICABLE;
        return page.record.statisticsCount > 0
          ? PASS
          : fail({ found: 0, expected: 'dated figures or original data worth citing' });
      }),
  },
];

export type { SiteContext };
