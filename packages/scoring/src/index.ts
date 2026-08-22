import { computeCategories, overallFromCategories } from './category.ts';
import { ALGORITHM_VERSION, GRADE_BANDS } from './constants.ts';
import { buildPriorityPlan } from './priority.ts';
import { clamp, round } from './statistics.ts';
import {
  SCORE_CATEGORIES,
  type Grade,
  type IssueSeverity,
  type ScoreCategory,
  type ScoringInput,
  type UfuqScoreResult,
} from './types.ts';

export * from './types.ts';
export * from './constants.ts';
export { calculatePerformanceScore, type PerformanceBreakdown } from './performance.ts';
export { computeCategories, computeFailureIntensity, overallFromCategories, scoreCategoryFromChecks } from './category.ts';
export { buildPriorityPlan } from './priority.ts';
export { erfc, logNormalScore } from './statistics.ts';

export function gradeFor(score: number): Grade {
  const band = GRADE_BANDS.find((b) => score >= b.min);
  return band ? band.grade : 'F';
}

export function gradeBandFor(score: number) {
  return GRADE_BANDS.find((b) => score >= b.min) ?? GRADE_BANDS[GRADE_BANDS.length - 1];
}

/**
 * The Ufuq Score.
 *
 * Overall = weighted mean of six category scores:
 *   Technical SEO 25% | Content SEO 20% | Performance 15%
 *   AEO 15%           | GEO 15%         | Security 10%
 *
 * Properties this implementation guarantees:
 *
 *  - **Bounded and monotonic.** Fixing any check never lowers the score;
 *    introducing a failure never raises it.
 *  - **Explainable.** Every point is traceable to a named check through
 *    `categories[c].contributions`, which is persisted to
 *    `Audit.scoreBreakdown`.
 *  - **Honest about missing data.** A category with no data is Not Applicable
 *    and its weight is redistributed, never scored as zero.
 *  - **Trustworthy at the top end.** Severity caps stop a site with an
 *    unresolved CRITICAL issue from showing a green category score.
 *  - **Reproducible.** Pure function of its input; the version is stamped on
 *    the result so historical audits are never silently re-scored.
 *
 * When *no* category is applicable the result is 0/F — the caller should treat
 * that as a failed audit rather than a genuine verdict.
 */
export function calculateUfuqScore(input: ScoringInput): UfuqScoreResult {
  const { categories } = computeCategories(input);

  const preciseScore = clamp(overallFromCategories(categories), 0, 100);
  const score = Math.round(preciseScore);

  const priorityActions = buildPriorityPlan(input, preciseScore);

  const severityCounts: Record<IssueSeverity, number> = {
    CRITICAL: 0,
    ERROR: 0,
    WARNING: 0,
    OPPORTUNITY: 0,
  };
  let checksRun = 0;
  let checksPassed = 0;
  let checksFailed = 0;
  const notApplicableCategories: ScoreCategory[] = [];

  for (const category of SCORE_CATEGORIES) {
    const result = categories[category];
    if (!result.applicable) notApplicableCategories.push(category);
    checksRun += result.checksRun;
    checksPassed += result.checksPassed;
    checksFailed += result.checksFailed;
    for (const severity of Object.keys(severityCounts) as IssueSeverity[]) {
      severityCounts[severity] += result.severityCounts[severity];
    }
  }

  return {
    score,
    preciseScore: round(preciseScore, 4),
    grade: gradeFor(score),
    categories,
    priorityActions,
    summary: {
      checksRun,
      checksPassed,
      checksFailed,
      severityCounts,
      notApplicableCategories,
    },
    algorithmVersion: ALGORITHM_VERSION,
  };
}

/**
 * Shape the result for persistence into `Audit` columns + `scoreBreakdown`.
 * Keeps the Prisma write in the worker to a single object spread.
 */
export function toAuditScoreFields(result: UfuqScoreResult) {
  return {
    ufuqScore: result.score,
    grade: result.grade,
    technicalScore: result.categories.TECHNICAL_SEO.score,
    contentScore: result.categories.CONTENT_SEO.score,
    performanceScore: result.categories.PERFORMANCE.score,
    aeoScore: result.categories.AEO.score,
    geoScore: result.categories.GEO.score,
    securityScore: result.categories.SECURITY.score,
    checksRun: result.summary.checksRun,
    checksPassed: result.summary.checksPassed,
    criticalCount: result.summary.severityCounts.CRITICAL,
    errorCount: result.summary.severityCounts.ERROR,
    warningCount: result.summary.severityCounts.WARNING,
    opportunityCount: result.summary.severityCounts.OPPORTUNITY,
    scoreBreakdown: {
      algorithmVersion: result.algorithmVersion,
      preciseScore: result.preciseScore,
      categories: result.categories,
      priorityActions: result.priorityActions,
      notApplicableCategories: result.summary.notApplicableCategories,
    },
  };
}
