import { isAllowed } from '../crawler/robots.ts';
import {
  fail,
  NOT_APPLICABLE,
  numericThreshold,
  PASS,
  withHtml,
  type PageUnit,
  type Rule,
  type RuleVerdict,
} from './types.ts';
import type { ExtractedPage } from '../extractors/page.ts';

/** Canonical rules only make sense on live pages that are meant to be indexed. */
function withLive200(unit: PageUnit, evaluate: (page: ExtractedPage) => RuleVerdict): RuleVerdict {
  if (unit.extracted === null || unit.crawl.httpStatus !== 200) return NOT_APPLICABLE;
  return evaluate(unit.extracted);
}

/** Technical SEO engine — 16 rules. */

/** Search engines whose blanket exclusion is a technical, not a GEO, failure. */
const MAJOR_SEARCH_AGENTS = ['*', 'Googlebot', 'Bingbot'];

function sameIgnoringSlash(a: string, b: string): boolean {
  const strip = (value: string) => {
    try {
      const url = new URL(value);
      url.hash = '';
      if (url.pathname.length > 1 && url.pathname.endsWith('/')) url.pathname = url.pathname.slice(0, -1);
      return url.toString();
    } catch {
      return value;
    }
  };
  return strip(a) === strip(b);
}

export const TECHNICAL_RULES: Rule[] = [
  {
    key: 'tech.robots.missing',
    scope: 'SITE',
    evaluate: (site) =>
      site.robotsStatus === 200 ? PASS : fail({ found: site.robotsStatus ?? 'no response', expected: 200 }),
  },

  {
    key: 'tech.robots.blocks-site',
    scope: 'SITE',
    evaluate: (site) => {
      if (site.robotsStatus !== 200) return NOT_APPLICABLE;
      const blocked = MAJOR_SEARCH_AGENTS.filter((agent) => !isAllowed(site.robots, agent, `${site.origin}/`));
      // AI crawlers are deliberately excluded here — blocking GPTBot is a GEO
      // finding with its own check, not a technical crawlability failure.
      return blocked.length === 0 ? PASS : fail({ blockedAgents: blocked });
    },
  },

  {
    key: 'tech.sitemap.missing',
    scope: 'SITE',
    evaluate: (site) =>
      site.sitemapDocuments.length > 0
        ? PASS
        : fail({ found: 'none', checked: ['robots.txt Sitemap:', '/sitemap.xml', '/sitemap_index.xml'] }),
  },

  {
    key: 'tech.sitemap.invalid',
    scope: 'SITE',
    evaluate: (site) => {
      if (site.sitemapDocuments.length === 0) return NOT_APPLICABLE;
      return site.sitemapErrors.length === 0 ? PASS : fail({ errors: site.sitemapErrors.slice(0, 5) });
    },
  },

  {
    key: 'tech.sitemap.url-not-indexable',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (!site.sitemapEntryUrls.has(unit.url)) return NOT_APPLICABLE;
      // A sitemap is a statement of intent, so anything listed there is
      // expected to be indexable — including URLs that never returned HTML.
      if (unit.extracted === null) {
        const status = unit.crawl.httpStatus;
        return status !== null && status !== 200
          ? fail({ found: `HTTP ${status}`, expected: 'indexable 200' })
          : PASS;
      }
      const { isIndexable, indexabilityReason } = unit.extracted.record;
      return isIndexable ? PASS : fail({ found: indexabilityReason, expected: 'indexable' });
    },
  },

  {
    key: 'tech.indexability.noindex',
    scope: 'PAGE',
    evaluate: (unit) =>
      withHtml(unit, (page) => {
        const { indexabilityReason, metaRobots, xRobotsTag } = page.record;
        if (indexabilityReason === 'NOINDEX_META' || indexabilityReason === 'X_ROBOTS') {
          return fail({ source: indexabilityReason, metaRobots, xRobotsTag });
        }
        return PASS;
      }),
  },

  {
    key: 'tech.indexability.blocked-by-robots',
    scope: 'PAGE',
    evaluate: (unit) =>
      unit.crawl.status === 'BLOCKED_BY_ROBOTS'
        ? fail({ found: 'Disallow match in robots.txt', url: unit.url })
        : PASS,
  },

  {
    key: 'tech.canonical.missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      withLive200(unit, (page) =>
        page.record.canonicalUrl === null ? fail({ found: 'no rel=canonical' }) : PASS,
      ),
  },

  {
    key: 'tech.canonical.points-to-non-200',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withHtml(unit, (page) => {
        const canonical = page.record.canonicalUrl;
        if (canonical === null) return NOT_APPLICABLE;
        const status = site.statusByUrl.get(canonical);
        // Unknown status means the target was outside the crawl, not broken.
        if (status === undefined) return NOT_APPLICABLE;
        return status === 200 ? PASS : fail({ canonical, found: status, expected: 200 });
      }),
  },

  {
    key: 'tech.canonical.non-self-referencing',
    scope: 'PAGE',
    evaluate: (unit) =>
      withHtml(unit, (page) => {
        const canonical = page.record.canonicalUrl;
        if (canonical === null) return NOT_APPLICABLE;
        return sameIgnoringSlash(canonical, page.record.url)
          ? PASS
          : fail({ canonical, pageUrl: page.record.url });
      }),
  },

  {
    key: 'tech.status.4xx',
    scope: 'PAGE',
    evaluate: (unit) => {
      const status = unit.crawl.httpStatus;
      if (status === null) return NOT_APPLICABLE;
      return status >= 400 && status < 500 ? fail({ found: status }) : PASS;
    },
  },

  {
    key: 'tech.status.5xx',
    scope: 'PAGE',
    evaluate: (unit) => {
      const status = unit.crawl.httpStatus;
      if (status === null) return NOT_APPLICABLE;
      return status >= 500 ? fail({ found: status }) : PASS;
    },
  },

  {
    key: 'tech.redirect.chain',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      const chain = unit.crawl.redirectChain;
      if (chain === null || chain.length === 0) return NOT_APPLICABLE;
      const maxHops = numericThreshold(site, 'tech.redirect.chain', 'maxHops', 1);
      return chain.length <= maxHops
        ? PASS
        : fail({ hops: chain.length, maxHops, path: chain.map((h) => h.location) });
    },
  },

  {
    key: 'tech.redirect.loop',
    scope: 'PAGE',
    evaluate: (unit) => {
      const chain = unit.crawl.redirectChain;
      if (chain === null || chain.length === 0) return NOT_APPLICABLE;
      return unit.crawl.errorMessage === 'Redirect loop'
        ? fail({ path: chain.map((h) => h.location) })
        : PASS;
    },
  },

  {
    key: 'tech.redirect.temporary',
    scope: 'PAGE',
    evaluate: (unit) => {
      const chain = unit.crawl.redirectChain;
      if (chain === null || chain.length === 0) return NOT_APPLICABLE;
      const temporary = chain.filter((hop) => hop.status === 302 || hop.status === 307);
      return temporary.length === 0
        ? PASS
        : fail({ found: temporary.map((h) => h.status), expected: '301 or 308' });
    },
  },

  {
    key: 'tech.url.inconsistent-host-or-slash',
    scope: 'SITE',
    evaluate: (site) => {
      // Both trailing-slash and non-slash variants of the same path returning
      // 200 means every such page exists twice as far as a crawler is concerned.
      const seen = new Map<string, string[]>();
      for (const unit of site.units) {
        if (unit.crawl.httpStatus !== 200) continue;
        try {
          const url = new URL(unit.url);
          if (url.pathname === '/') continue;
          const stripped = url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
          const bucket = seen.get(stripped) ?? [];
          bucket.push(unit.url);
          seen.set(stripped, bucket);
        } catch {
          /* unparsable URL is reported elsewhere */
        }
      }
      const collisions = [...seen.values()].filter((urls) => urls.length > 1);
      return collisions.length === 0 ? PASS : fail({ variants: collisions.slice(0, 5) });
    },
  },
];
