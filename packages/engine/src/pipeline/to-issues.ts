import type { RuleEngineResult, RuleResult } from './rule-engine.ts';

/**
 * RuleResult[] -> the two shapes the rest of the system consumes:
 *   1. `CheckOutcome[]` for @ufuq/scoring
 *   2. `AuditIssue` / `AuditIssuePage` rows for Prisma
 *
 * The catalog is injected rather than imported so the engine stays independent
 * of @ufuq/database.
 */

export interface IssueTypeMeta {
  key: string;
  name: string;
  category: string;
  scoreCategory: string;
  defaultSeverity: 'CRITICAL' | 'ERROR' | 'WARNING' | 'OPPORTUNITY';
  weight: number;
  scope: 'SITE' | 'PAGE';
  effort: 'LOW' | 'MEDIUM' | 'HIGH';
  description: string;
  whyItMatters?: string;
  howToFix?: string;
}

/** Matches the CheckOutcome interface in @ufuq/scoring. */
export interface CheckOutcome {
  key: string;
  category: string;
  severity: string;
  weight: number;
  scope: 'SITE' | 'PAGE';
  effort: string;
  applicableUnits: number;
  failedUnits: number;
}

export interface AuditIssueRecord {
  issueTypeKey: string;
  category: string;
  scoreCategory: string;
  severity: string;
  title: string;
  description: string;
  impact: string | null;
  howToFix: string | null;
  applicableUrlCount: number;
  affectedUrlCount: number;
  sampleUrls: string[];
  evidence: Record<string, unknown> | null;
  weight: number;
  /** Filled by the scoring pass so the UI shows the same figures as the score. */
  failureIntensity?: number;
  pointsRecoverable?: number;
  priorityRank?: number | null;
  pages: Array<{ url: string; urlHash: string; evidence: Record<string, unknown> | null }>;
}

const SAMPLE_LIMIT = 10;

export function toCheckOutcomes(
  engine: RuleEngineResult,
  catalog: readonly IssueTypeMeta[],
): CheckOutcome[] {
  const byKey = new Map(catalog.map((entry) => [entry.key, entry]));
  const outcomes: CheckOutcome[] = [];

  for (const result of engine.results) {
    const meta = byKey.get(result.key);
    // A result with no catalog entry cannot be scored; the drift guard exists
    // to make sure this never happens in production.
    if (!meta) continue;
    outcomes.push({
      key: result.key,
      category: meta.scoreCategory,
      severity: meta.defaultSeverity,
      weight: meta.weight,
      scope: meta.scope,
      effort: meta.effort,
      applicableUnits: result.applicableUnits,
      failedUnits: result.failedUnits,
    });
  }

  return outcomes;
}

export function toAuditIssues(
  engine: RuleEngineResult,
  catalog: readonly IssueTypeMeta[],
): AuditIssueRecord[] {
  const byKey = new Map(catalog.map((entry) => [entry.key, entry]));
  const issues: AuditIssueRecord[] = [];

  for (const result of engine.results) {
    if (result.failedUnits === 0) continue;
    const meta = byKey.get(result.key);
    if (!meta) continue;

    issues.push({
      issueTypeKey: result.key,
      category: meta.category,
      scoreCategory: meta.scoreCategory,
      severity: meta.defaultSeverity,
      title: meta.name,
      description: meta.description,
      impact: meta.whyItMatters ?? null,
      howToFix: meta.howToFix ?? null,
      applicableUrlCount: result.applicableUnits,
      affectedUrlCount: result.failedUnits,
      sampleUrls: result.affected.slice(0, SAMPLE_LIMIT).map((a) => a.url),
      evidence: result.evidence ?? null,
      weight: meta.weight,
      pages: result.affected.map((a) => ({
        url: a.url,
        urlHash: a.urlHash,
        evidence: a.evidence ?? null,
      })),
    });
  }

  // Most severe first, then by breadth — the order the dashboard renders in
  // before the scoring engine computes exact priority ranks.
  const order = { CRITICAL: 0, ERROR: 1, WARNING: 2, OPPORTUNITY: 3 } as const;
  issues.sort(
    (a, b) =>
      order[a.severity as keyof typeof order] - order[b.severity as keyof typeof order] ||
      b.affectedUrlCount - a.affectedUrlCount ||
      a.issueTypeKey.localeCompare(b.issueTypeKey),
  );

  return issues;
}

export type { RuleResult };
