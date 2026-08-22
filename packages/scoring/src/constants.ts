import type { EffortLevel, Grade, IssueSeverity, ScoreCategory } from './types.ts';

export const ALGORITHM_VERSION = '1.0.0';

/**
 * The six weighted buckets of the Ufuq Score. Must sum to 1.
 * Changing these requires bumping ALGORITHM_VERSION — historical audits store
 * their own weights in Audit.scoreBreakdown and are never retro-scored.
 */
export const CATEGORY_WEIGHTS: Record<ScoreCategory, number> = {
  TECHNICAL_SEO: 0.25,
  CONTENT_SEO: 0.2,
  PERFORMANCE: 0.15,
  AEO: 0.15,
  GEO: 0.15,
  SECURITY: 0.1,
};

/**
 * Severity multiplies a check's declared weight. A CRITICAL check dominates
 * its category even when its IssueType weight is modest.
 */
export const SEVERITY_WEIGHT_MULTIPLIER: Record<IssueSeverity, number> = {
  CRITICAL: 3,
  ERROR: 2,
  WARNING: 1,
  OPPORTUNITY: 0.5,
};

/**
 * Concavity of the prevalence -> failure curve, per severity.
 *
 * failureIntensity = prevalence ** exponent
 *
 * Exponents below 1 make the curve concave, so a severe problem on a small
 * share of pages still costs most of the check. A noindex on 5% of pages is
 * not "5% of a problem" — with exponent 0.35 it costs ~30% of the check.
 * OPPORTUNITY checks stay near-linear because partial adoption really is
 * partial value.
 */
export const PREVALENCE_EXPONENT: Record<IssueSeverity, number> = {
  CRITICAL: 0.35,
  ERROR: 0.5,
  WARNING: 0.7,
  OPPORTUNITY: 0.9,
};

/**
 * Hard ceilings on a category score when unresolved issues of a given severity
 * exist. Prevents "97/100 — but your homepage is noindexed", which destroys
 * trust in the number faster than any weighting mistake.
 *
 * Only the strictest applicable cap is used.
 */
export const CATEGORY_SCORE_CAPS: Partial<Record<IssueSeverity, number>> = {
  CRITICAL: 59, // cannot leave the red band
  ERROR: 84, // cannot reach the green band
};

/**
 * A cap only fires once the failure is material — a single ERROR on 1 page out
 * of 5,000 should not cap the whole category.
 */
export const CAP_TRIGGER_INTENSITY: Record<IssueSeverity, number> = {
  CRITICAL: 0.01, // any critical failure at all
  ERROR: 0.25,
  WARNING: 1.01, // never caps
  OPPORTUNITY: 1.01, // never caps
};

/** Implementation cost divisor used when ranking the "Fix This First" plan. */
export const EFFORT_COST: Record<EffortLevel, number> = {
  LOW: 1,
  MEDIUM: 1.8,
  HIGH: 3,
};

/** Nudges urgent-but-cheap work up the action plan. */
export const SEVERITY_URGENCY: Record<IssueSeverity, number> = {
  CRITICAL: 1.5,
  ERROR: 1.25,
  WARNING: 1,
  OPPORTUNITY: 0.9,
};

/** Inclusive lower bounds, evaluated top-down. */
export const GRADE_BANDS: ReadonlyArray<{ min: number; grade: Grade; label: string; color: string }> = [
  { min: 95, grade: 'A+', label: 'Exceptional', color: '#059669' },
  { min: 90, grade: 'A', label: 'Excellent', color: '#10B981' },
  { min: 80, grade: 'B', label: 'Good', color: '#84CC16' },
  { min: 70, grade: 'C', label: 'Fair', color: '#EAB308' },
  { min: 60, grade: 'D', label: 'Needs Work', color: '#F97316' },
  { min: 50, grade: 'E', label: 'Poor', color: '#EF4444' },
  { min: 0, grade: 'F', label: 'Critical', color: '#DC2626' },
];

/**
 * Lighthouse v10+ log-normal control points.
 * p10 = the value scoring 90; median = the value scoring 50.
 */
export const METRIC_CURVES = {
  LCP: { p10: 2500, median: 4000 },
  FCP: { p10: 1800, median: 3000 },
  TBT: { p10: 200, median: 600 },
  CLS: { p10: 0.1, median: 0.25 },
  SI: { p10: 3387, median: 5800 },
  /** Field-only. Google CWV thresholds: good <= 200ms, poor > 500ms. */
  INP: { p10: 200, median: 500 },
  /** Google thresholds: good <= 800ms, poor > 1800ms. */
  TTFB: { p10: 800, median: 1800 },
} as const;

/** Lighthouse v10 performance category weights (lab composite fallback). */
export const LAB_METRIC_WEIGHTS = {
  FCP: 0.1,
  SI: 0.1,
  LCP: 0.25,
  TBT: 0.3,
  CLS: 0.25,
} as const;

/** Ufuq field-data weights. INP replaces TBT; TTFB is surfaced explicitly. */
export const FIELD_METRIC_WEIGHTS = {
  LCP: 0.35,
  INP: 0.3,
  CLS: 0.25,
  TTFB: 0.1,
} as const;

/**
 * Field data reflects real users, so it outweighs lab data — but lab data is
 * what makes the report actionable, so it never drops out entirely.
 */
export const PERFORMANCE_BLEND = { field: 0.6, lab: 0.4 } as const;

/**
 * When a category has BOTH metric-derived data and rule-engine checks
 * (only PERFORMANCE does today), this is the metric share of the blend.
 */
export const PERFORMANCE_METRIC_SHARE = 0.75;

/** Strictest-first severity ordering. Cap evaluation short-circuits on the first hit. */
export const ISSUE_SEVERITY_ORDER: readonly IssueSeverity[] = [
  'CRITICAL',
  'ERROR',
  'WARNING',
  'OPPORTUNITY',
];
