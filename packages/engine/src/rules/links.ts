import { SITEMAP_DEPTH } from '../crawler/store.ts';
import {
  fail,
  NOT_APPLICABLE,
  numericThreshold,
  PASS,
  withIndexableHtml,
  type Rule,
  type SiteContext,
} from './types.ts';

/** Internal links engine — 6 rules. Score bucket: TECHNICAL_SEO. */

export const LINK_RULES: Rule[] = [
  {
    key: 'links.internal.broken',
    scope: 'PAGE',
    evaluate: (unit) => {
      if (unit.extracted === null) return NOT_APPLICABLE;
      const broken = unit.extracted.record.brokenLinksOut;
      if (unit.extracted.record.internalLinksOut === 0) return NOT_APPLICABLE;
      return broken === 0 ? PASS : fail({ brokenLinks: broken, totalInternal: unit.extracted.record.internalLinksOut });
    },
  },

  {
    key: 'links.orphan-page',
    scope: 'PAGE',
    evaluate: (unit) => {
      if (unit.extracted === null) return NOT_APPLICABLE;
      // The entry point has no inbound links by definition and is not orphaned.
      if (unit.crawl.depth === 0) return NOT_APPLICABLE;
      return unit.extracted.record.isOrphan
        ? fail({ inboundLinks: 0, discoveredVia: unit.crawl.discoverySource })
        : PASS;
    },
  },

  {
    key: 'links.click-depth-excessive',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (unit.extracted === null) return NOT_APPLICABLE;
      // An orphan has no click path at all; that is the orphan finding, not a
      // depth finding, and reporting both would double-charge one defect.
      if (unit.crawl.depth === SITEMAP_DEPTH) return NOT_APPLICABLE;
      const maxDepth = numericThreshold(site, 'links.click-depth-excessive', 'maxDepth', 3);
      return unit.crawl.depth <= maxDepth ? PASS : fail({ found: unit.crawl.depth, maxDepth });
    },
  },

  {
    key: 'links.anchor.generic',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        if (page.links.internalLinksOut === 0) return NOT_APPLICABLE;
        const generic = page.links.genericAnchorCount;
        return generic === 0
          ? PASS
          : fail({
              genericAnchors: generic,
              examples: page.links.links.filter((l) => l.isGenericAnchor).slice(0, 5).map((l) => l.anchorText),
            });
      }),
  },

  {
    key: 'links.external.broken',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (unit.extracted === null) return NOT_APPLICABLE;
      const external = unit.extracted.links.externalLinks;
      if (external.length === 0) return NOT_APPLICABLE;
      // Only external URLs the crawl actually resolved can be judged; we do not
      // fetch off-site links, so most will be unknown and simply not counted.
      const broken = external.filter((link) => {
        const status = site.statusByUrl.get(link.href);
        return status !== undefined && status >= 400;
      });
      return broken.length === 0 ? PASS : fail({ broken: broken.map((l) => l.href).slice(0, 5) });
    },
  },

  {
    key: 'links.internal.nofollow',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        const nofollowInternal = page.links.internalLinks.filter((l) => l.nofollow);
        if (page.links.internalLinksOut === 0) return NOT_APPLICABLE;
        return nofollowInternal.length === 0
          ? PASS
          : fail({ count: nofollowInternal.length, examples: nofollowInternal.slice(0, 5).map((l) => l.href) });
      }),
  },
];

export type { SiteContext };
