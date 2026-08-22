import {
  CAP_TRIGGER_INTENSITY,
  CATEGORY_SCORE_CAPS,
  CATEGORY_WEIGHTS,
  ISSUE_SEVERITY_ORDER,
  PERFORMANCE_METRIC_SHARE,
  PREVALENCE_EXPONENT,
  SEVERITY_WEIGHT_MULTIPLIER,
} from './constants.ts';
import { calculatePerformanceScore, type PerformanceBreakdown } from './performance.ts';
import { clamp01, round } from './statistics.ts';
import {

  SCORE_CATEGORIES,
  type CategoryResult,
  type CheckContribution,
  type CheckOutcome,
  type IssueSeverity,
  type ScoreCategory,
  type ScoringInput,
} from './types.ts';

function emptySeverityCounts(): Record<IssueSeverity, number> {
  return { CRITICAL: 0, ERROR: 0, WARNING: 0, OPPORTUNITY: 0 };
}

/**
 * Severity-shaped failure intensity for a single check.
 *
 * prevalence 0   -> 0            (clean pass, no penalty)
 * prevalence 1   -> 1            (total failure, full penalty)
 * prevalence p   -> p ** exponent, concave for severe checks
 */
export function computeFailureIntensity(
  severity: IssueSeverity,
  failedUnits: number,
  applicableUnits: number,
): { prevalence: number; failureIntensity: number } {
  if (applicableUnits <= 0) return { prevalence: 0, failureIntensity: 0 };
  const prevalence = clamp01(failedUnits / applicableUnits);
  if (prevalence === 0) return { prevalence: 0, failureIntensity: 0 };
  const exponent = PREVALENCE_EXPONENT[severity];
  return { prevalence, failureIntensity: clamp01(prevalence ** exponent) };
}

/**
 * Score one category from its rule-engine checks.
 *
 * Weighted-pass model: every applicable check contributes
 * `weight x severityMultiplier` to the denominator and
 * `weight x severityMultiplier x (1 - failureIntensity)` to the numerator.
 * The result is explainable to a customer as "you passed X of Y weighted
 * checks", which a black-box penalty accumulator is not.
 */
export function scoreCategoryFromChecks(
  category: ScoreCategory,
  checks: readonly CheckOutcome[],
): CategoryResult {
  const applicable = checks.filter((c) => !c.muted && c.applicableUnits > 0 && c.weight > 0);

  const severityCounts = emptySeverityCounts();
  const contributions: CheckContribution[] = [];

  let weightedSum = 0;
  let weightTotal = 0;
  let checksPassed = 0;
  let checksFailed = 0;

  for (const check of applicable) {
    const { prevalence, failureIntensity } = computeFailureIntensity(
      check.severity,
      check.failedUnits,
      check.applicableUnits,
    );
    const effectiveWeight = check.weight * SEVERITY_WEIGHT_MULTIPLIER[check.severity];
    const checkScore = 1 - failureIntensity;

    weightedSum += effectiveWeight * checkScore;
    weightTotal += effectiveWeight;

    if (failureIntensity > 0) {
      checksFailed += 1;
      severityCounts[check.severity] += 1;
    } else {
      checksPassed += 1;
    }

    contributions.push({
      key: check.key,
      category,
      severity: check.severity,
      effort: check.effort,
      weight: effectiveWeight,
      applicableUnits: check.applicableUnits,
      failedUnits: check.failedUnits,
      prevalence: round(prevalence, 4),
      failureIntensity: round(failureIntensity, 4),
      checkScore: round(checkScore, 4),
      // Filled in below, once weightTotal is final.
      pointsLostInCategory: 0,
    });
  }

  if (weightTotal === 0) {
    return {
      category,
      score: null,
      applicable: false,
      nominalWeight: CATEGORY_WEIGHTS[category],
      effectiveWeight: 0,
      rawScore: null,
      capApplied: null,
      capReason: null,
      checksRun: 0,
      checksPassed: 0,
      checksFailed: 0,
      severityCounts,
      contributions: [],
    };
  }

  const withPoints: CheckContribution[] = contributions.map((c) => ({
    ...c,
    pointsLostInCategory: round((100 * c.weight * c.failureIntensity) / weightTotal, 3),
  }));

  const rawScore = (100 * weightedSum) / weightTotal;

  // ---- Severity caps ------------------------------------------------------
  let capApplied: number | null = null;
  let capReason: string | null = null;

  for (const severity of ISSUE_SEVERITY_ORDER) {
    const cap = CATEGORY_SCORE_CAPS[severity];
    if (cap === undefined) continue;
    const trigger = CAP_TRIGGER_INTENSITY[severity];
    const offender = withPoints.find((c) => c.severity === severity && c.failureIntensity >= trigger);
    if (offender && rawScore > cap) {
      capApplied = cap;
      capReason = `Capped at ${cap} by unresolved ${severity} issue: ${offender.key}`;
      break; // ISSUE_SEVERITY_ORDER is strictest-first
    }
  }

  const score = capApplied === null ? rawScore : Math.min(rawScore, capApplied);

  return {
    category,
    score: round(score, 2),
    applicable: true,
    nominalWeight: CATEGORY_WEIGHTS[category],
    effectiveWeight: 0, // assigned during renormalisation
    rawScore: round(rawScore, 2),
    capApplied,
    capReason,
    checksRun: applicable.length,
    checksPassed,
    checksFailed,
    severityCounts,
    contributions: withPoints,
  };
}

export interface CategoryComputation {
  categories: Record<ScoreCategory, CategoryResult>;
  performance: PerformanceBreakdown;
}

/**
 * Score all six categories and renormalise weights across the applicable ones.
 *
 * A category is Not Applicable when it produced no scoreable checks and no
 * metric data — e.g. PERFORMANCE when the PageSpeed Insights call failed. Its
 * weight is redistributed proportionally rather than scored as zero, so an
 * upstream API outage cannot silently cost a customer 15 points.
 */
export function computeCategories(input: ScoringInput): CategoryComputation {
  const byCategory = new Map<ScoreCategory, CheckOutcome[]>();
  for (const category of SCORE_CATEGORIES) byCategory.set(category, []);
  for (const check of input.checks) {
    byCategory.get(check.category)?.push(check);
  }

  const performance = calculatePerformanceScore(input.performance);

  const results = {} as Record<ScoreCategory, CategoryResult>;
  for (const category of SCORE_CATEGORIES) {
    results[category] = scoreCategoryFromChecks(category, byCategory.get(category) ?? []);
  }

  // PERFORMANCE blends measured metrics with its rule-engine checks
  // (render-blocking resources, uncompressed assets, missing dimensions...).
  const perfChecks = results.PERFORMANCE;
  if (performance.score !== null) {
    const blended =
      perfChecks.applicable && perfChecks.score !== null
        ? performance.score * PERFORMANCE_METRIC_SHARE +
          perfChecks.score * (1 - PERFORMANCE_METRIC_SHARE)
        : performance.score;

    results.PERFORMANCE = {
      ...perfChecks,
      applicable: true,
      score: round(
        perfChecks.capApplied === null ? blended : Math.min(blended, perfChecks.capApplied),
        2,
      ),
      rawScore: round(blended, 2),
    };
  }

  // ---- Renormalise weights over applicable categories ---------------------
  const applicableWeight = SCORE_CATEGORIES.reduce(
    (sum, c) => (results[c].applicable ? sum + CATEGORY_WEIGHTS[c] : sum),
    0,
  );

  for (const category of SCORE_CATEGORIES) {
    const result = results[category];
    results[category] = {
      ...result,
      effectiveWeight:
        result.applicable && applicableWeight > 0
          ? round(CATEGORY_WEIGHTS[category] / applicableWeight, 6)
          : 0,
    };
  }

  return { categories: results, performance };
}

/** Weighted roll-up of the applicable category scores. Returns 0-100. */
export function overallFromCategories(categories: Record<ScoreCategory, CategoryResult>): number {
  let total = 0;
  let weight = 0;
  for (const category of SCORE_CATEGORIES) {
    const result = categories[category];
    if (!result.applicable || result.score === null) continue;
    total += result.score * result.effectiveWeight;
    weight += result.effectiveWeight;
  }
  return weight > 0 ? total / weight : 0;
}

