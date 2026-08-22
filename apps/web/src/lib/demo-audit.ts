import { calculateUfuqScore, type CheckOutcome, type UfuqScoreResult } from '@ufuq/scoring';
import { CATEGORY_TO_SCORE_CATEGORY, ISSUE_TYPES, type IssueTypeSeed } from '@ufuq/catalog';

/**
 * A representative audit built from the real 80-check seed catalog and scored
 * by the real scoring engine — no hardcoded numbers anywhere on the dashboard.
 *
 * This stands in for a completed `Audit` row until the Phase 2 crawler exists.
 * Once it does, this module is deleted and the page reads from Prisma instead;
 * the component tree below it consumes `UfuqScoreResult` either way.
 */

export const PAGES_CRAWLED = 128;

/**
 * Failing page counts, keyed by IssueType.key. Absent = check passes.
 * Exported so aeo/geo dashboard mocks derive their sub-scores from the same
 * numbers the Overview dashboard's AEO/GEO category scores come from, rather
 * than a second, driftable set of made-up percentages.
 */
export const FAILURE_PROFILE: Record<string, number> = {
  'tech.canonical.missing': 41,
  'tech.status.4xx': 7,
  'tech.redirect.chain': 23,
  'tech.sitemap.url-not-indexable': 12,
  'tech.indexability.noindex': 2,
  'content.meta.missing': 58,
  'content.title.length': 34,
  'content.h1.missing': 9,
  'content.image.alt-missing': 71,
  'content.thin': 19,
  'content.opengraph.incomplete': 96,
  'links.internal.broken': 14,
  'links.orphan-page': 6,
  'links.anchor.generic': 44,
  'schema.missing': 62,
  'schema.breadcrumb.missing': 88,
  'perf.image.unoptimized': 74,
  'perf.render-blocking': 51,
  'perf.image.missing-dimensions': 63,
  'aeo.answer.missing-direct': 92,
  'aeo.heading.no-questions': 81,
  'aeo.faq.section-missing': 104,
  'aeo.summary.missing': 97,
  'aeo.content.wall-of-text': 55,
  'geo.crawler.gptbot-blocked': 1,
  'geo.crawler.google-extended-blocked': 1,
  'geo.entity.sameas-missing': 1,
  'geo.eeat.author-missing': 86,
  'geo.freshness.stale': 47,
  'geo.llms-txt.missing': 1,
  'sec.hsts.missing': 1,
  'sec.csp.missing': 1,
  'sec.headers.missing': 1,
};

/** Exported so aeo/geo/performance dashboard mocks stay numerically consistent with the Overview score. */
export const DEMO_PERFORMANCE_INPUT = {
  lighthouseScore: 61,
  lab: { lcpMs: 3400, fcpMs: 1900, clsScore: 0.14, tbtMs: 410, siMs: 4100, ttfbMs: 780 },
  field: { lcpMs: 3100, inpMs: 240, cls: 0.11, ttfbMs: 690 },
};

function toCheckOutcome(seed: IssueTypeSeed): CheckOutcome {
  const applicableUnits = seed.scope === 'SITE' ? 1 : PAGES_CRAWLED;
  return {
    key: seed.key,
    category: CATEGORY_TO_SCORE_CATEGORY[seed.category],
    severity: seed.defaultSeverity,
    weight: seed.weight,
    scope: seed.scope,
    effort: seed.effort,
    applicableUnits,
    failedUnits: Math.min(FAILURE_PROFILE[seed.key] ?? 0, applicableUnits),
  };
}

export interface DemoAudit {
  result: UfuqScoreResult;
  pagesCrawled: number;
  domain: string;
  /** Lookup so the UI can show human copy for a check key. */
  catalog: Map<string, IssueTypeSeed>;
}

export function buildDemoAudit(): DemoAudit {
  const result = calculateUfuqScore({
    checks: ISSUE_TYPES.map(toCheckOutcome),
    performance: DEMO_PERFORMANCE_INPUT,
    pagesCrawled: PAGES_CRAWLED,
  });

  return {
    result,
    pagesCrawled: PAGES_CRAWLED,
    domain: 'example-store.com',
    catalog: new Map(ISSUE_TYPES.map((s) => [s.key, s])),
  };
}
