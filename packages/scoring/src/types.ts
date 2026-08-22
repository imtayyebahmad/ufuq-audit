/**
 * Pure types for the Ufuq Scoring Engine.
 *
 * Deliberately declared as const-object unions rather than TS enums so this
 * package stays runtime-dependency-free and structurally compatible with the
 * Prisma-generated enums (`ScoreCategory`, `IssueSeverity`, `EffortLevel`)
 * without importing @prisma/client into the worker hot path.
 */

export const SCORE_CATEGORIES = [
  'TECHNICAL_SEO',
  'CONTENT_SEO',
  'PERFORMANCE',
  'AEO',
  'GEO',
  'SECURITY',
] as const;
export type ScoreCategory = (typeof SCORE_CATEGORIES)[number];

export const ISSUE_SEVERITIES = ['CRITICAL', 'ERROR', 'WARNING', 'OPPORTUNITY'] as const;
export type IssueSeverity = (typeof ISSUE_SEVERITIES)[number];

export const EFFORT_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export type CheckScope = 'SITE' | 'PAGE';

export type Grade = 'A+' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

/**
 * The output of one deterministic check for one audit, already aggregated
 * across pages by the Rule Engine.
 *
 * A check that does not apply to this site (e.g. no articles => no Article
 * schema check) must be reported with `applicableUnits: 0` so it is excluded
 * from the denominator rather than silently counted as a pass.
 */
export interface CheckOutcome {
  /** IssueType.key, e.g. "tech.canonical.missing" */
  readonly key: string;
  readonly category: ScoreCategory;
  readonly severity: IssueSeverity;
  /** IssueType.weight — relative importance inside its category (1-10). */
  readonly weight: number;
  readonly scope: CheckScope;
  readonly effort: EffortLevel;
  /** Pages the check could apply to. SITE-scope checks use 1. */
  readonly applicableUnits: number;
  /** Pages that failed the check. */
  readonly failedUnits: number;
  /** Muted checks still surface in the UI but contribute nothing to the score. */
  readonly muted?: boolean;
}

/** Core Web Vitals + Lighthouse inputs for the Performance bucket. */
export interface PerformanceInput {
  /** Lighthouse performance score 0-100 from PageSpeed Insights (lab). */
  readonly lighthouseScore?: number | null;
  readonly lab?: {
    readonly lcpMs?: number | null;
    readonly fcpMs?: number | null;
    readonly clsScore?: number | null;
    readonly tbtMs?: number | null;
    readonly siMs?: number | null;
    readonly ttfbMs?: number | null;
  };
  /** CrUX field data. Trusted over lab data when present. */
  readonly field?: {
    readonly lcpMs?: number | null;
    readonly inpMs?: number | null;
    readonly cls?: number | null;
    readonly ttfbMs?: number | null;
  };
}

export interface ScoringInput {
  readonly checks: readonly CheckOutcome[];
  readonly performance?: PerformanceInput | null;
  /** Total pages crawled — used for sanity checks and reporting only. */
  readonly pagesCrawled?: number;
}

export interface CheckContribution {
  readonly key: string;
  readonly category: ScoreCategory;
  readonly severity: IssueSeverity;
  readonly effort: EffortLevel;
  readonly weight: number;
  readonly applicableUnits: number;
  readonly failedUnits: number;
  /** Raw prevalence: failedUnits / applicableUnits, 0-1. */
  readonly prevalence: number;
  /** Severity-shaped prevalence, 0-1. 0 = full pass, 1 = total failure. */
  readonly failureIntensity: number;
  /** 0-1 pass score for this check. */
  readonly checkScore: number;
  /** Weighted points lost inside the category, expressed on a 0-100 scale. */
  readonly pointsLostInCategory: number;
}

export interface CategoryResult {
  readonly category: ScoreCategory;
  /** null when the category is Not Applicable (no applicable checks / no data). */
  readonly score: number | null;
  readonly applicable: boolean;
  /** Configured weight (0-1). */
  readonly nominalWeight: number;
  /** Weight after N/A renormalisation (0-1). */
  readonly effectiveWeight: number;
  /** Score before severity caps were applied. */
  readonly rawScore: number | null;
  /** Cap that clamped the score, if any. */
  readonly capApplied: number | null;
  readonly capReason: string | null;
  readonly checksRun: number;
  readonly checksPassed: number;
  readonly checksFailed: number;
  readonly severityCounts: Record<IssueSeverity, number>;
  readonly contributions: readonly CheckContribution[];
}

export interface PriorityAction {
  readonly key: string;
  readonly category: ScoreCategory;
  readonly severity: IssueSeverity;
  readonly effort: EffortLevel;
  readonly affectedUrls: number;
  readonly applicableUrls: number;
  /** Ufuq points recovered by fully fixing this check (exact, by recomputation). */
  readonly pointsRecoverable: number;
  /** pointsRecoverable adjusted for implementation cost — the sort key. */
  readonly priorityScore: number;
  readonly rank: number;
}

export interface UfuqScoreResult {
  /** 0-100, integer. */
  readonly score: number;
  /** Unrounded score — persist this for accurate deltas between audits. */
  readonly preciseScore: number;
  readonly grade: Grade;
  readonly categories: Record<ScoreCategory, CategoryResult>;
  readonly priorityActions: readonly PriorityAction[];
  readonly summary: {
    readonly checksRun: number;
    readonly checksPassed: number;
    readonly checksFailed: number;
    readonly severityCounts: Record<IssueSeverity, number>;
    readonly notApplicableCategories: readonly ScoreCategory[];
  };
  /** Version of the scoring model — persisted so old audits stay reproducible. */
  readonly algorithmVersion: string;
}
