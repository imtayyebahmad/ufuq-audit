import { RULES, type CatalogEntry } from '../rules/registry.ts';
import type { PageUnit, Rule, RuleVerdict, SiteContext } from '../rules/types.ts';

/**
 * Deterministic rule execution.
 *
 * Turns a `SiteContext` into `CheckOutcome[]` — exactly the shape
 * `@ufuq/scoring` consumes — plus the per-URL evidence that becomes
 * `AuditIssue` / `AuditIssuePage` rows.
 *
 * Nothing here scores anything. The engine counts applicable and failed units;
 * the weighting, severity caps, and roll-up all live in the scoring package.
 */

export interface AffectedUrl {
  url: string;
  urlHash: string;
  evidence?: Record<string, unknown>;
}

export interface RuleResult {
  key: string;
  scope: 'SITE' | 'PAGE';
  applicableUnits: number;
  failedUnits: number;
  affected: AffectedUrl[];
  /** Site-scope evidence, or the first page's evidence as a representative. */
  evidence?: Record<string, unknown>;
  /** Rule threw — reported rather than swallowed, and excluded from scoring. */
  error?: string;
}

export interface RuleEngineResult {
  results: RuleResult[];
  /** Rules that threw. A non-empty list means the audit is partially blind. */
  errors: Array<{ key: string; message: string }>;
  rulesRun: number;
  unitsEvaluated: number;
}

export interface RunRulesOptions {
  rules?: readonly Rule[];
  /**
   * Catalog entries, used only to skip inactive checks. When omitted every
   * registered rule runs.
   */
  catalog?: readonly CatalogEntry[];
}

function safeVerdict(evaluate: () => RuleVerdict): { verdict: RuleVerdict; error?: string } {
  try {
    return { verdict: evaluate() };
  } catch (err) {
    // A rule that throws must not take the audit down with it. The check is
    // excluded from scoring (applicableUnits 0) rather than counted as a pass,
    // so a broken rule lowers confidence instead of inflating the score.
    return { verdict: { applicable: false, failed: false }, error: err instanceof Error ? err.message : String(err) };
  }
}

export function runRules(site: SiteContext, options: RunRulesOptions = {}): RuleEngineResult {
  const active = options.catalog
    ? new Set(options.catalog.filter((e) => e.isActive !== false).map((e) => e.key))
    : null;

  const rules = (options.rules ?? RULES).filter((rule) => active === null || active.has(rule.key));

  const results: RuleResult[] = [];
  const errors: Array<{ key: string; message: string }> = [];

  for (const rule of rules) {
    if (rule.scope === 'SITE') {
      const { verdict, error } = safeVerdict(() => rule.evaluate(site));
      if (error) errors.push({ key: rule.key, message: error });

      // A site rule may override the denominator when its prevalence is really
      // per-URL rather than a single yes/no.
      const units = rule.units?.(site);
      const applicableUnits = verdict.applicable ? (units?.applicable ?? 1) : 0;
      const failedUnits = verdict.applicable && verdict.failed ? (units?.failed ?? 1) : 0;

      results.push({
        key: rule.key,
        scope: 'SITE',
        applicableUnits,
        failedUnits,
        affected: verdict.failed ? [{ url: site.origin, urlHash: 'site' }] : [],
        evidence: verdict.evidence,
        error,
      });
      continue;
    }

    let applicableUnits = 0;
    let failedUnits = 0;
    const affected: AffectedUrl[] = [];
    let firstError: string | undefined;

    for (const unit of site.units) {
      const { verdict, error } = safeVerdict(() => rule.evaluate(unit, site));
      if (error && firstError === undefined) {
        firstError = error;
        errors.push({ key: rule.key, message: error });
      }
      if (!verdict.applicable) continue;
      applicableUnits++;
      if (!verdict.failed) continue;
      failedUnits++;
      affected.push({ url: unit.url, urlHash: unit.urlHash, evidence: verdict.evidence });
    }

    results.push({
      key: rule.key,
      scope: 'PAGE',
      applicableUnits,
      failedUnits,
      affected,
      evidence: affected[0]?.evidence,
      error: firstError,
    });
  }

  return { results, errors, rulesRun: rules.length, unitsEvaluated: site.units.length };
}

/** Every check that failed at least once. */
export function failingResults(result: RuleEngineResult): RuleResult[] {
  return result.results.filter((r) => r.failedUnits > 0);
}

/** Distinct issue keys produced — the fixture oracle compares against this. */
export function producedIssueKeys(result: RuleEngineResult): string[] {
  return failingResults(result).map((r) => r.key).sort();
}

export type { PageUnit, SiteContext };
