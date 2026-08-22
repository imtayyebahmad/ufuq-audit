/**
 * Verifies the seed catalog on its own terms AND against @ufuq/scoring.
 *
 * Runs with no dependencies installed:
 *   node --experimental-strip-types packages/database/prisma/seed/verify.ts
 *
 * Catches the failure modes that only appear once data meets algorithm: a
 * bucket with no checks, a single check dominating a category, a severity that
 * makes a perfect site un-scoreable, or a weight that breaks monotonicity.
 */
import {
  calculateUfuqScore,
  SEVERITY_WEIGHT_MULTIPLIER,
  type CheckOutcome,
  type ScoreCategory,
} from '../../../scoring/src/index.ts';
import { PLANS } from './plans.seed.ts';
import {
  byScoreCategory,
  CATEGORY_TO_SCORE_CATEGORY,
  EXPECTED_CHECK_COUNT,
  ISSUE_TYPES,
  type IssueTypeSeed,
} from './issue-types/index.ts';

let failures = 0;
function assert(name: string, cond: boolean, detail = '') {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failures++;
}

const PAGES = 50;

/** Seed row -> scoring input. `failed` is the number of failing pages. */
function toCheck(seed: IssueTypeSeed, failed = 0): CheckOutcome {
  const applicable = seed.scope === 'SITE' ? 1 : PAGES;
  return {
    key: seed.key,
    category: CATEGORY_TO_SCORE_CATEGORY[seed.category],
    severity: seed.defaultSeverity,
    weight: seed.weight,
    scope: seed.scope,
    effort: seed.effort,
    applicableUnits: applicable,
    failedUnits: Math.min(failed, applicable),
  };
}

const allPass = ISSUE_TYPES.map((s) => toCheck(s, 0));
const allFail = ISSUE_TYPES.map((s) => toCheck(s, s.scope === 'SITE' ? 1 : PAGES));
const GOOD_PERF = {
  lighthouseScore: 97,
  lab: { lcpMs: 1300, fcpMs: 850, clsScore: 0.01, tbtMs: 60, siMs: 1700, ttfbMs: 250 },
  field: { lcpMs: 1500, inpMs: 110, cls: 0.02, ttfbMs: 350 },
};

// ---------------------------------------------------------------------------
console.log('\n[1] Catalog integrity');
assert('exactly 80 checks', ISSUE_TYPES.length === EXPECTED_CHECK_COUNT, `got ${ISSUE_TYPES.length}`);

const keys = ISSUE_TYPES.map((s) => s.key);
assert('all keys unique', new Set(keys).size === keys.length);
assert('all names unique', new Set(ISSUE_TYPES.map((s) => s.name)).size === ISSUE_TYPES.length);

const PREFIX: Record<IssueTypeSeed['engine'], string> = {
  technical: 'tech.',
  content: 'content.',
  links: 'links.',
  schema: 'schema.',
  performance: 'perf.',
  aeo: 'aeo.',
  geo: 'geo.',
  security: 'sec.',
};
const badPrefix = ISSUE_TYPES.filter((s) => !s.key.startsWith(PREFIX[s.engine]));
assert('key prefix matches engine', badPrefix.length === 0, badPrefix.map((s) => s.key).join(', '));

const badKeyShape = keys.filter((k) => !/^[a-z]+(\.[a-z0-9-]+)+$/.test(k));
assert('keys are lowercase dotted slugs', badKeyShape.length === 0, badKeyShape.join(', '));

const badWeight = ISSUE_TYPES.filter((s) => !(s.weight >= 1 && s.weight <= 10));
assert('weights within 1-10', badWeight.length === 0, badWeight.map((s) => s.key).join(', '));

const SEV = ['CRITICAL', 'ERROR', 'WARNING', 'OPPORTUNITY'];
const SCOPE = ['SITE', 'PAGE'];
const EFFORT = ['LOW', 'MEDIUM', 'HIGH'];
assert(
  'severity/scope/effort are valid enum values',
  ISSUE_TYPES.every(
    (s) => SEV.includes(s.defaultSeverity) && SCOPE.includes(s.scope) && EFFORT.includes(s.effort),
  ),
);

const thinCopy = ISSUE_TYPES.filter(
  (s) => s.description.length < 30 || s.whyItMatters.length < 60 || s.howToFix.length < 30,
);
assert('every check has real copy', thinCopy.length === 0, thinCopy.map((s) => s.key).join(', '));

const badThresholds = ISSUE_TYPES.filter((s) => {
  if (!s.thresholds) return false;
  try {
    return JSON.parse(JSON.stringify(s.thresholds)) === undefined;
  } catch {
    return true;
  }
});
assert('thresholds are JSON-serialisable', badThresholds.length === 0);

// ---------------------------------------------------------------------------
console.log('\n[2] Score-bucket coverage');
const grouped = byScoreCategory();
const CATS = Object.keys(grouped) as ScoreCategory[];
for (const cat of CATS) {
  const rows = grouped[cat];
  const weight = rows.reduce((s, r) => s + r.weight * SEVERITY_WEIGHT_MULTIPLIER[r.defaultSeverity], 0);
  const maxShare = Math.max(...rows.map((r) => (r.weight * SEVERITY_WEIGHT_MULTIPLIER[r.defaultSeverity]) / weight));
  const crit = rows.filter((r) => r.defaultSeverity === 'CRITICAL').length;
  console.log(
    `        ${cat.padEnd(14)} checks=${String(rows.length).padStart(2)}  weight=${String(weight).padStart(5)}  maxShare=${(maxShare * 100).toFixed(1)}%  critical=${crit}`,
  );
  assert(`  ${cat}: at least 5 checks`, rows.length >= 5, `got ${rows.length}`);
  // No single check may dominate a bucket, or the score becomes a proxy for
  // that one check rather than a category assessment.
  assert(`  ${cat}: no check exceeds 30% of bucket weight`, maxShare <= 0.3, `max=${(maxShare * 100).toFixed(1)}%`);
}
assert('every bucket is populated', CATS.every((c) => grouped[c].length > 0));

// ---------------------------------------------------------------------------
console.log('\n[2b] Eight-module alignment');

/** The 8 product modules. The catalog must cover every one of them, always. */
const CORE_MODULES = [
  'technical',
  'content', // surfaced as "On-Page" in product copy
  'performance',
  'links',
  'schema',
  'aeo',
  'geo',
  'security',
] as const;

const byEngine = new Map<string, IssueTypeSeed[]>();
for (const row of ISSUE_TYPES) {
  const list = byEngine.get(row.engine) ?? [];
  list.push(row);
  byEngine.set(row.engine, list);
}

console.log('        engine       module            checks  score bucket     ai-fix');
for (const mod of CORE_MODULES) {
  const rows = byEngine.get(mod) ?? [];
  const bucket = rows[0] ? CATEGORY_TO_SCORE_CATEGORY[rows[0].category] : '-';
  const ai = rows.filter((r) => r.aiPromptKey).length;
  console.log(
    `        ${mod.padEnd(12)} ${(rows[0]?.category ?? '-').padEnd(17)} ${String(rows.length).padStart(6)}  ${bucket.padEnd(16)} ${ai}`,
  );
}

assert('exactly 8 engine modules', byEngine.size === 8, `got ${byEngine.size}: ${[...byEngine.keys()].join(', ')}`);
assert(
  'every core module is populated',
  CORE_MODULES.every((m) => (byEngine.get(m)?.length ?? 0) > 0),
  CORE_MODULES.filter((m) => !byEngine.has(m)).join(', '),
);
assert(
  'no module below 5 checks',
  CORE_MODULES.every((m) => (byEngine.get(m)?.length ?? 0) >= 5),
  CORE_MODULES.filter((m) => (byEngine.get(m)?.length ?? 0) < 5).join(', '),
);
assert(
  'no unexpected engine slipped in',
  [...byEngine.keys()].every((e) => (CORE_MODULES as readonly string[]).includes(e)),
  [...byEngine.keys()].filter((e) => !(CORE_MODULES as readonly string[]).includes(e)).join(', '),
);
// One module must roll up into exactly one bucket, or the score is ambiguous.
assert(
  'each module maps to a single score bucket',
  CORE_MODULES.every(
    (m) => new Set((byEngine.get(m) ?? []).map((r) => CATEGORY_TO_SCORE_CATEGORY[r.category])).size === 1,
  ),
);

// AI fix layer: a bucket with no generative fix is a blind spot in the
// one-click-fix surface.
const aiByBucket = new Map<string, number>();
for (const row of ISSUE_TYPES) {
  if (!row.aiPromptKey) continue;
  const b = CATEGORY_TO_SCORE_CATEGORY[row.category];
  aiByBucket.set(b, (aiByBucket.get(b) ?? 0) + 1);
}
const aiRows = ISSUE_TYPES.filter((r) => r.aiPromptKey);
const SLUG = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/;
console.log(
  `        AI-assisted: ${aiRows.length}/${ISSUE_TYPES.length} checks, ${new Set(aiRows.map((r) => r.aiPromptKey)).size} distinct prompt templates`,
);
assert(
  'every score bucket has at least one AI-assisted fix',
  CATS.every((c) => (aiByBucket.get(c) ?? 0) > 0),
  CATS.filter((c) => !(aiByBucket.get(c) ?? 0)).join(', '),
);
assert(
  'aiPromptKey values are valid slugs',
  aiRows.every((r) => SLUG.test(r.aiPromptKey!)),
  aiRows.filter((r) => !SLUG.test(r.aiPromptKey!)).map((r) => r.aiPromptKey).join(', '),
);


// ---------------------------------------------------------------------------
console.log('\n[3] Scoring integration');
const perfect = calculateUfuqScore({ checks: allPass, performance: GOOD_PERF, pagesCrawled: PAGES });
assert('clean site scores 100 / A+', perfect.score === 100 && perfect.grade === 'A+', `got ${perfect.score} ${perfect.grade}`);
assert('clean site: 80 checks run, 0 failed', perfect.summary.checksRun === 80 && perfect.summary.checksFailed === 0);
assert('clean site: no category N/A', perfect.summary.notApplicableCategories.length === 0);

const doomed = calculateUfuqScore({
  checks: allFail,
  performance: { lighthouseScore: 0, field: { lcpMs: 25000, inpMs: 4000, cls: 2.5, ttfbMs: 15000 } },
  pagesCrawled: PAGES,
});
assert('everything broken scores 0 / F', doomed.score === 0 && doomed.grade === 'F', `got ${doomed.score}`);

// Each bucket must be able to reach 100 on its own merits.
for (const cat of CATS) {
  if (cat === 'PERFORMANCE') continue; // blended with metrics, covered above
  const only = ISSUE_TYPES.filter((s) => CATEGORY_TO_SCORE_CATEGORY[s.category] === cat).map((s) => toCheck(s, 0));
  const r = calculateUfuqScore({ checks: only, performance: null, pagesCrawled: PAGES });
  assert(`  ${cat} reaches 100 when clean`, r.categories[cat].score === 100, `got ${r.categories[cat].score}`);
}

// ---------------------------------------------------------------------------
console.log('\n[4] Severity semantics hold with real weights');
const criticals = ISSUE_TYPES.filter((s) => s.defaultSeverity === 'CRITICAL');
assert('catalog defines critical checks', criticals.length > 0, `${criticals.length} criticals`);

let capOk = true;
let capBad = '';
for (const crit of criticals) {
  const cat = CATEGORY_TO_SCORE_CATEGORY[crit.category];
  const checks = ISSUE_TYPES.map((s) => toCheck(s, s.key === crit.key ? (s.scope === 'SITE' ? 1 : 1) : 0));
  const r = calculateUfuqScore({ checks, performance: GOOD_PERF, pagesCrawled: PAGES });
  const score = r.categories[cat].score ?? 100;
  if (score > 59) {
    capOk = false;
    capBad = `${crit.key} left ${cat} at ${score}`;
    break;
  }
}
assert('any single CRITICAL failure caps its bucket at 59', capOk, capBad);

// An OPPORTUNITY must never cap anything — that would make green unreachable.
const opps = ISSUE_TYPES.filter((s) => s.defaultSeverity === 'OPPORTUNITY');
let oppOk = true;
let oppBad = '';
for (const opp of opps) {
  const cat = CATEGORY_TO_SCORE_CATEGORY[opp.category];
  const checks = ISSUE_TYPES.map((s) => toCheck(s, s.key === opp.key ? (s.scope === 'SITE' ? 1 : PAGES) : 0));
  const r = calculateUfuqScore({ checks, performance: GOOD_PERF, pagesCrawled: PAGES });
  if (r.categories[cat].capApplied !== null) {
    oppOk = false;
    oppBad = `${opp.key} capped ${cat}`;
    break;
  }
}
assert('no OPPORTUNITY check ever caps a bucket', oppOk, oppBad);

// ---------------------------------------------------------------------------
console.log('\n[5] Monotonicity over the real catalog');
const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
let mono = true;
let monoBad = '';
outer: for (let trial = 0; trial < 60; trial++) {
  const rand = rng(trial * 104729 + 7);
  const checks = ISSUE_TYPES.map((s) => {
    const applicable = s.scope === 'SITE' ? 1 : PAGES;
    return toCheck(s, Math.floor(rand() * (applicable + 1)));
  });
  const base = calculateUfuqScore({ checks, performance: GOOD_PERF }).preciseScore;
  for (const chk of checks) {
    if (chk.failedUnits === 0) continue;
    const better = checks.map((x) => (x.key === chk.key ? { ...x, failedUnits: x.failedUnits - 1 } : x));
    const after = calculateUfuqScore({ checks: better, performance: GOOD_PERF }).preciseScore;
    if (after < base - 1e-9) {
      mono = false;
      monoBad = `${chk.key}: ${base.toFixed(4)} -> ${after.toFixed(4)}`;
      break outer;
    }
  }
}
assert('fixing any check never lowers the score (60 randomised sites)', mono, monoBad);

// ---------------------------------------------------------------------------
console.log('\n[6] Scenario: AI crawlers blocked, everything else clean');
const aiBlocked = new Set([
  'geo.crawler.gptbot-blocked',
  'geo.crawler.claudebot-blocked',
  'geo.crawler.oai-searchbot-blocked',
  'geo.crawler.perplexitybot-blocked',
  'geo.crawler.google-extended-blocked',
]);
const blocked = calculateUfuqScore({
  checks: ISSUE_TYPES.map((s) => toCheck(s, aiBlocked.has(s.key) ? 1 : 0)),
  performance: GOOD_PERF,
  pagesCrawled: PAGES,
});
console.log(`        overall=${blocked.score} (${blocked.grade})  GEO=${blocked.categories.GEO.score}`);
console.log(`        top fix: ${blocked.priorityActions[0]?.key} (+${blocked.priorityActions[0]?.pointsRecoverable})`);
assert('GEO collapses into the red band', (blocked.categories.GEO.score ?? 100) <= 59);
assert('other buckets stay at 100', blocked.categories.TECHNICAL_SEO.score === 100 && blocked.categories.CONTENT_SEO.score === 100);
assert('overall still penalised meaningfully', blocked.score < 92 && blocked.score > 80, `got ${blocked.score}`);
assert('a blocked AI crawler is the #1 action', aiBlocked.has(blocked.priorityActions[0]?.key ?? ''));

// ---------------------------------------------------------------------------
console.log('\n[7] Plan catalog');
assert('4 plans', PLANS.length === 4);
assert('plan keys unique', new Set(PLANS.map((p) => p.key)).size === PLANS.length);
const sorted = [...PLANS].sort((a, b) => a.sortOrder - b.sortOrder);
assert('quotas increase monotonically by tier', sorted.every((p, i) => i === 0 || p.maxPagesPerAudit > sorted[i - 1]!.maxPagesPerAudit));
assert('price increases monotonically by tier', sorted.every((p, i) => i === 0 || p.priceMonthlyCents > sorted[i - 1]!.priceMonthlyCents));
assert('free tier is actually free', sorted[0]!.priceMonthlyCents === 0);
assert('white-label is agency-only', PLANS.filter((p) => p.whiteLabelEnabled).map((p) => p.key).join() === 'agency');

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
