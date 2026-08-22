import { AEO_RULES } from './aeo.ts';
import { CONTENT_RULES } from './content.ts';
import { GEO_RULES } from './geo.ts';
import { LINK_RULES } from './links.ts';
import { PERFORMANCE_RULES } from './performance.ts';
import { SCHEMA_RULES } from './schema.ts';
import { SECURITY_RULES } from './security.ts';
import { TECHNICAL_RULES } from './technical.ts';
import type { Rule } from './types.ts';

/**
 * The rule registry, keyed by `IssueType.key`.
 */
export const RULES: Rule[] = [
  ...TECHNICAL_RULES, // 16
  ...CONTENT_RULES, // 15
  ...LINK_RULES, //  6
  ...SCHEMA_RULES, //  7
  ...PERFORMANCE_RULES, //  6
  ...AEO_RULES, // 10
  ...GEO_RULES, // 12
  ...SECURITY_RULES, //  8
];

export const RULE_REGISTRY: ReadonlyMap<string, Rule> = new Map(RULES.map((rule) => [rule.key, rule]));

export {
  AEO_RULES, CONTENT_RULES, GEO_RULES, LINK_RULES,
  PERFORMANCE_RULES, SCHEMA_RULES, SECURITY_RULES, TECHNICAL_RULES,
};

/** Minimal catalog shape the guard needs. Avoids depending on @ufuq/database. */
export interface CatalogEntry {
  key: string;
  scope: 'SITE' | 'PAGE';
  isActive?: boolean;
}

export interface DriftReport {
  /** Seeded checks with no rule — these silently score as passes. */
  missingRules: string[];
  /** Rules with no seeded check — these throw on insert. */
  orphanRules: string[];
  /** Key present in both, but the rule and the catalog disagree on scope. */
  scopeMismatches: Array<{ key: string; catalog: string; rule: string }>;
  /** Two rules registered under one key. */
  duplicateRuleKeys: string[];
  ok: boolean;
}

/**
 * Registry drift guard.
 *
 * A seeded check with no rule is the dangerous direction: the engine reports
 * "80 checks run, 80 passed" and every customer's score is inflated by a check
 * that never executed. Nothing downstream can detect that — the audit looks
 * healthier than the site is. The opposite direction throws loudly on insert,
 * so it is merely annoying.
 *
 * Run at worker boot, before any audit is accepted.
 */
export function checkRegistryDrift(
  catalog: readonly CatalogEntry[],
  rules: readonly Rule[] = RULES,
): DriftReport {
  const active = catalog.filter((entry) => entry.isActive !== false);
  const catalogByKey = new Map(active.map((entry) => [entry.key, entry]));

  const seen = new Set<string>();
  const duplicateRuleKeys: string[] = [];
  for (const rule of rules) {
    if (seen.has(rule.key)) duplicateRuleKeys.push(rule.key);
    seen.add(rule.key);
  }

  const missingRules = active.filter((entry) => !seen.has(entry.key)).map((entry) => entry.key).sort();
  const orphanRules = rules.filter((rule) => !catalogByKey.has(rule.key)).map((rule) => rule.key).sort();

  const scopeMismatches: DriftReport['scopeMismatches'] = [];
  for (const rule of rules) {
    const entry = catalogByKey.get(rule.key);
    if (entry && entry.scope !== rule.scope) {
      scopeMismatches.push({ key: rule.key, catalog: entry.scope, rule: rule.scope });
    }
  }

  return {
    missingRules,
    orphanRules,
    scopeMismatches,
    duplicateRuleKeys,
    ok:
      missingRules.length === 0 &&
      orphanRules.length === 0 &&
      scopeMismatches.length === 0 &&
      duplicateRuleKeys.length === 0,
  };
}

export class RegistryDriftError extends Error {
  readonly report: DriftReport;

  constructor(report: DriftReport) {
    const parts: string[] = [];
    if (report.missingRules.length > 0) {
      parts.push(
        `${report.missingRules.length} seeded check(s) have no rule and would score as passing: ${report.missingRules.join(', ')}`,
      );
    }
    if (report.orphanRules.length > 0) {
      parts.push(`${report.orphanRules.length} rule(s) have no seeded IssueType: ${report.orphanRules.join(', ')}`);
    }
    if (report.scopeMismatches.length > 0) {
      parts.push(
        `scope mismatch: ${report.scopeMismatches.map((m) => `${m.key} (catalog=${m.catalog}, rule=${m.rule})`).join(', ')}`,
      );
    }
    if (report.duplicateRuleKeys.length > 0) {
      parts.push(`duplicate rule keys: ${report.duplicateRuleKeys.join(', ')}`);
    }
    super(`Rule registry drift detected. ${parts.join('; ')}`);
    this.name = 'RegistryDriftError';
    this.report = report;
  }
}

/** Throwing form, for worker boot. */
export function assertRegistryMatchesCatalog(
  catalog: readonly CatalogEntry[],
  rules: readonly Rule[] = RULES,
): void {
  const report = checkRegistryDrift(catalog, rules);
  if (!report.ok) throw new RegistryDriftError(report);
}
