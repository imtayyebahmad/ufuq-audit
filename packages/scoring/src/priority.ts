import { computeCategories, overallFromCategories } from './category.ts';
import { EFFORT_COST, SEVERITY_URGENCY } from './constants.ts';
import { round } from './statistics.ts';
import type { CheckOutcome, PriorityAction, ScoringInput } from './types.ts';

const DEFAULT_PLAN_LIMIT = 50;

/**
 * Build the "Fix This First" action plan.
 *
 * `pointsRecoverable` is computed exactly, by re-running the whole scoring
 * pipeline with the candidate check forced to pass. That is deliberate: an
 * approximation would drift from the headline score once weight
 * renormalisation and severity caps are involved, and "fix this to gain 6.2
 * points" is only credible if fixing it actually gains 6.2 points.
 *
 * Ranking then discounts by implementation effort and boosts by urgency, so a
 * one-line robots.txt fix outranks a site-wide content rewrite of equal value.
 */
export function buildPriorityPlan(
  input: ScoringInput,
  baselineScore: number,
  limit: number = DEFAULT_PLAN_LIMIT,
): PriorityAction[] {
  const failing = input.checks.filter(
    (c) => !c.muted && c.applicableUnits > 0 && c.weight > 0 && c.failedUnits > 0,
  );
  if (failing.length === 0) return [];

  const actions: Omit<PriorityAction, 'rank'>[] = [];

  for (const candidate of failing) {
    const repaired: CheckOutcome[] = input.checks.map((c) =>
      c.key === candidate.key ? { ...c, failedUnits: 0 } : c,
    );

    const { categories } = computeCategories({ ...input, checks: repaired });
    const repairedScore = overallFromCategories(categories);
    const pointsRecoverable = Math.max(0, repairedScore - baselineScore);

    const priorityScore =
      (pointsRecoverable * SEVERITY_URGENCY[candidate.severity]) / EFFORT_COST[candidate.effort];

    actions.push({
      key: candidate.key,
      category: candidate.category,
      severity: candidate.severity,
      effort: candidate.effort,
      affectedUrls: candidate.failedUnits,
      applicableUrls: candidate.applicableUnits,
      pointsRecoverable: round(pointsRecoverable, 2),
      priorityScore: round(priorityScore, 4),
    });
  }

  actions.sort(
    (a, b) =>
      b.priorityScore - a.priorityScore ||
      b.pointsRecoverable - a.pointsRecoverable ||
      a.key.localeCompare(b.key), // stable, deterministic tie-break
  );

  return actions.slice(0, limit).map((action, index) => ({ ...action, rank: index + 1 }));
}
