/**
 * Regenerates docs/CHECKS.md from the seed catalog, so the published check list
 * can never drift from what the engine actually runs.
 *
 *   pnpm --filter @ufuq/database docs:checks
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { SEVERITY_WEIGHT_MULTIPLIER, type ScoreCategory } from '../../../scoring/src/index.ts';
import { byScoreCategory, CATEGORY_TO_SCORE_CATEGORY, ISSUE_TYPES } from './issue-types/index.ts';

const SEVERITY_ICON = { CRITICAL: '🔴', ERROR: '🟠', WARNING: '🟡', OPPORTUNITY: '🔵' } as const;
const CATEGORY_WEIGHT: Record<ScoreCategory, string> = {
  TECHNICAL_SEO: '25%',
  CONTENT_SEO: '20%',
  PERFORMANCE: '15%',
  AEO: '15%',
  GEO: '15%',
  SECURITY: '10%',
};

const grouped = byScoreCategory();
const out: string[] = [];

out.push('# Check Catalog', '');
out.push(`Generated from the seed catalog — ${ISSUE_TYPES.length} MVP checks across 8 engines and 6 score buckets.`);
out.push('Do not edit by hand; run `pnpm --filter @ufuq/database docs:checks`.', '');
out.push('🔴 Critical · 🟠 Error · 🟡 Warning · 🔵 Opportunity', '');

out.push('| Bucket | Score weight | Checks | Bucket weight | Critical |');
out.push('|---|---|---|---|---|');
for (const [cat, rows] of Object.entries(grouped) as [ScoreCategory, typeof ISSUE_TYPES][]) {
  const w = rows.reduce((s, r) => s + r.weight * SEVERITY_WEIGHT_MULTIPLIER[r.defaultSeverity], 0);
  const crit = rows.filter((r) => r.defaultSeverity === 'CRITICAL').length;
  out.push(`| ${cat} | ${CATEGORY_WEIGHT[cat]} | ${rows.length} | ${w} | ${crit} |`);
}
out.push('');

for (const [cat, rows] of Object.entries(grouped) as [ScoreCategory, typeof ISSUE_TYPES][]) {
  out.push(`## ${cat} — ${CATEGORY_WEIGHT[cat]} of the Ufuq Score`, '');
  out.push('| | Key | Check | Engine | Scope | Weight | Effort |');
  out.push('|---|---|---|---|---|---|---|');
  for (const r of [...rows].sort(
    (a, b) =>
      b.weight * SEVERITY_WEIGHT_MULTIPLIER[b.defaultSeverity] -
      a.weight * SEVERITY_WEIGHT_MULTIPLIER[a.defaultSeverity] || a.key.localeCompare(b.key),
  )) {
    out.push(
      `| ${SEVERITY_ICON[r.defaultSeverity]} | \`${r.key}\` | ${r.name} | ${r.engine} | ${r.scope} | ${r.weight} | ${r.effort} |`,
    );
  }
  out.push('');
}

const withAi = ISSUE_TYPES.filter((r) => r.aiPromptKey);
out.push('## AI-assisted fixes', '');
out.push(`${withAi.length} of ${ISSUE_TYPES.length} checks route through the AI fix layer:`, '');
out.push('| Check | Prompt template |');
out.push('|---|---|');
for (const r of withAi) out.push(`| \`${r.key}\` | \`${r.aiPromptKey}\` |`);
out.push('');
out.push('Engine → score bucket mapping:', '');
out.push('```');
for (const [engine, bucket] of Object.entries(CATEGORY_TO_SCORE_CATEGORY)) {
  out.push(`${engine.padEnd(16)} -> ${bucket}`);
}
out.push('```');

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../../../../docs/CHECKS.md');
writeFileSync(target, out.join('\n') + '\n', 'utf8');
console.log(`Wrote ${target} (${ISSUE_TYPES.length} checks)`);
