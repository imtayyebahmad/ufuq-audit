import { calculateUfuqScore, logNormalScore, computeCategories, overallFromCategories } from '../src/index.ts';
import type { CheckOutcome, ScoringInput } from '../src/types.ts';

let failures = 0;
function assert(name: string, cond: boolean, detail = '') {
  if (cond) {
    console.log(`  PASS  ${name}${detail ? '  ' + detail : ''}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? '  ' + detail : ''}`);
  }
}
function near(a: number, b: number, eps = 0.5) {
  return Math.abs(a - b) <= eps;
}

// ---------------------------------------------------------------------------
console.log('\n[1] Log-normal curve control points (must match Lighthouse)');
assert('LCP 2500ms -> 90', near(logNormalScore({ p10: 2500, median: 4000 }, 2500) * 100, 90, 0.01));
assert('LCP 4000ms -> 50', near(logNormalScore({ p10: 2500, median: 4000 }, 4000) * 100, 50, 0.01));
assert('CLS 0.1 -> 90', near(logNormalScore({ p10: 0.1, median: 0.25 }, 0.1) * 100, 90, 0.01));
assert('CLS 0.25 -> 50', near(logNormalScore({ p10: 0.1, median: 0.25 }, 0.25) * 100, 50, 0.01));
assert('INP 200ms -> 90', near(logNormalScore({ p10: 200, median: 500 }, 200) * 100, 90, 0.01));
assert('monotonic decreasing', logNormalScore({ p10: 2500, median: 4000 }, 1000) > logNormalScore({ p10: 2500, median: 4000 }, 8000));
assert('bounded [0,1]', logNormalScore({ p10: 2500, median: 4000 }, 1e9) >= 0 && logNormalScore({ p10: 2500, median: 4000 }, 1) <= 1);

// ---------------------------------------------------------------------------
const c = (
  key: string,
  category: CheckOutcome['category'],
  severity: CheckOutcome['severity'],
  weight: number,
  failedUnits: number,
  applicableUnits: number,
  effort: CheckOutcome['effort'] = 'MEDIUM',
  scope: CheckOutcome['scope'] = 'PAGE',
): CheckOutcome => ({ key, category, severity, weight, scope, effort, applicableUnits, failedUnits });

const CATALOG: CheckOutcome[] = [
  c('tech.https.missing', 'TECHNICAL_SEO', 'CRITICAL', 9, 0, 1, 'MEDIUM', 'SITE'),
  c('tech.robots.missing', 'TECHNICAL_SEO', 'ERROR', 6, 0, 1, 'LOW', 'SITE'),
  c('tech.sitemap.missing', 'TECHNICAL_SEO', 'ERROR', 6, 0, 1, 'LOW', 'SITE'),
  c('tech.noindex.unintended', 'TECHNICAL_SEO', 'CRITICAL', 10, 0, 40),
  c('tech.canonical.missing', 'TECHNICAL_SEO', 'ERROR', 7, 0, 40, 'LOW'),
  c('tech.status.4xx', 'TECHNICAL_SEO', 'ERROR', 8, 0, 40),
  c('tech.redirect.chain', 'TECHNICAL_SEO', 'WARNING', 4, 0, 40, 'LOW'),
  c('content.title.missing', 'CONTENT_SEO', 'CRITICAL', 9, 0, 40, 'LOW'),
  c('content.title.length', 'CONTENT_SEO', 'WARNING', 5, 0, 40, 'LOW'),
  c('content.meta.missing', 'CONTENT_SEO', 'ERROR', 7, 0, 40, 'LOW'),
  c('content.h1.missing', 'CONTENT_SEO', 'ERROR', 7, 0, 40, 'LOW'),
  c('content.img.alt', 'CONTENT_SEO', 'WARNING', 5, 0, 40, 'MEDIUM'),
  c('content.thin', 'CONTENT_SEO', 'WARNING', 6, 0, 40, 'HIGH'),
  c('perf.render.blocking', 'PERFORMANCE', 'WARNING', 5, 0, 40, 'MEDIUM'),
  c('perf.img.unoptimized', 'PERFORMANCE', 'OPPORTUNITY', 4, 0, 40, 'MEDIUM'),
  c('aeo.answer.direct', 'AEO', 'ERROR', 8, 0, 40, 'MEDIUM'),
  c('aeo.heading.question', 'AEO', 'WARNING', 6, 0, 40, 'MEDIUM'),
  c('aeo.faq.schema', 'AEO', 'OPPORTUNITY', 5, 0, 40, 'LOW'),
  c('geo.crawler.gptbot', 'GEO', 'CRITICAL', 9, 0, 1, 'LOW', 'SITE'),
  c('geo.crawler.claudebot', 'GEO', 'CRITICAL', 9, 0, 1, 'LOW', 'SITE'),
  c('geo.entity.organization', 'GEO', 'ERROR', 8, 0, 1, 'LOW', 'SITE'),
  c('geo.eeat.author', 'GEO', 'WARNING', 6, 0, 40, 'HIGH'),
  c('sec.ssl.expired', 'SECURITY', 'CRITICAL', 10, 0, 1, 'MEDIUM', 'SITE'),
  c('sec.hsts.missing', 'SECURITY', 'WARNING', 5, 0, 1, 'LOW', 'SITE'),
  c('sec.csp.missing', 'SECURITY', 'OPPORTUNITY', 4, 0, 1, 'MEDIUM', 'SITE'),
];

const GOOD_PERF = { lighthouseScore: 96, lab: { lcpMs: 1400, fcpMs: 900, clsScore: 0.02, tbtMs: 90, siMs: 1800, ttfbMs: 300 }, field: { lcpMs: 1600, inpMs: 120, cls: 0.03, ttfbMs: 400 } };

console.log('\n[2] Perfect site -> A+');
const perfect = calculateUfuqScore({ checks: CATALOG, performance: GOOD_PERF, pagesCrawled: 40 });
assert('score >= 95', perfect.score >= 95, `score=${perfect.score} grade=${perfect.grade}`);
assert('grade A+', perfect.grade === 'A+');
assert('no priority actions', perfect.priorityActions.length === 0);
assert('all 6 categories applicable', perfect.summary.notApplicableCategories.length === 0);
assert('checksFailed = 0', perfect.summary.checksFailed === 0);

console.log('\n[3] Realistic broken site');
const broken = CATALOG.map((chk) => {
  const fails: Record<string, number> = {
    'tech.noindex.unintended': 3,
    'tech.canonical.missing': 22,
    'tech.status.4xx': 5,
    'tech.redirect.chain': 9,
    'content.meta.missing': 28,
    'content.h1.missing': 11,
    'content.img.alt': 31,
    'content.thin': 14,
    'perf.img.unoptimized': 26,
    'aeo.answer.direct': 34,
    'aeo.heading.question': 30,
    'aeo.faq.schema': 38,
    'geo.crawler.gptbot': 1,
    'geo.crawler.claudebot': 1,
    'geo.entity.organization': 1,
    'geo.eeat.author': 33,
    'sec.hsts.missing': 1,
    'sec.csp.missing': 1,
  };
  return fails[chk.key] ? { ...chk, failedUnits: fails[chk.key] } : chk;
});
const badPerf = { lighthouseScore: 38, lab: { lcpMs: 5200, fcpMs: 3100, clsScore: 0.31, tbtMs: 890, siMs: 6400, ttfbMs: 1500 }, field: { lcpMs: 4800, inpMs: 420, cls: 0.28, ttfbMs: 1400 } };
const input: ScoringInput = { checks: broken, performance: badPerf, pagesCrawled: 40 };
const res = calculateUfuqScore(input);

console.log(`        overall=${res.score} (${res.grade})  precise=${res.preciseScore}`);
for (const [k, v] of Object.entries(res.categories)) {
  console.log(`        ${k.padEnd(14)} ${String(v.score).padStart(6)}  raw=${String(v.rawScore).padStart(6)}  w=${v.effectiveWeight}  ${v.capReason ?? ''}`);
}
assert('score in (0,100)', res.score > 0 && res.score < 100);
assert('TECHNICAL capped by CRITICAL noindex', res.categories.TECHNICAL_SEO.capApplied === 59);
assert('GEO held in red band by CRITICAL AI-crawler block', (res.categories.GEO.score ?? 100) <= 59, `score=${res.categories.GEO.score}`);
assert('SECURITY not capped (no critical fail)', res.categories.SECURITY.capApplied === null);
assert('CONTENT below the 84 ERROR ceiling', (res.categories.CONTENT_SEO.score ?? 100) <= 84, `score=${res.categories.CONTENT_SEO.score}`);
// A cap is only *recorded* when it actually clamped a higher raw score.
const capInvariant = Object.values(res.categories).every((v) => v.capApplied === null || (v.score ?? 0) <= v.capApplied);
assert('recorded caps always bind', capInvariant);
const critInvariant = Object.values(res.categories).every((v) => v.severityCounts.CRITICAL === 0 || (v.score ?? 100) <= 59);
assert('any unresolved CRITICAL keeps its category <= 59', critInvariant);
assert('critical count = 3', res.summary.severityCounts.CRITICAL === 3, `got ${res.summary.severityCounts.CRITICAL}`);

console.log('\n[4] Priority plan — pointsRecoverable must be exact');
console.log('        rank  points  prio    severity     effort  key');
for (const a of res.priorityActions.slice(0, 8)) {
  console.log(`        ${String(a.rank).padStart(4)}  ${String(a.pointsRecoverable).padStart(6)}  ${String(a.priorityScore).padStart(6)}  ${a.severity.padEnd(11)} ${a.effort.padEnd(6)}  ${a.key}`);
}
const top = res.priorityActions[0];
const afterFix = calculateUfuqScore({ ...input, checks: broken.map((x) => (x.key === top.key ? { ...x, failedUnits: 0 } : x)) });
assert(
  'fixing #1 gains exactly pointsRecoverable',
  near(afterFix.preciseScore - res.preciseScore, top.pointsRecoverable, 0.011),
  `predicted=${top.pointsRecoverable} actual=${(afterFix.preciseScore - res.preciseScore).toFixed(4)}`,
);
assert('ranks are 1..n contiguous', res.priorityActions.every((a, i) => a.rank === i + 1));

console.log('\n[5] Not-Applicable renormalisation (PSI outage)');
const noPerf = calculateUfuqScore({ checks: broken.filter((x) => x.category !== 'PERFORMANCE'), performance: null });
const wsum = Object.values(noPerf.categories).reduce((s, v) => s + v.effectiveWeight, 0);
assert('PERFORMANCE is N/A', noPerf.categories.PERFORMANCE.applicable === false && noPerf.categories.PERFORMANCE.score === null);
assert('effective weights sum to 1', near(wsum, 1, 1e-5), `sum=${wsum}`);
assert('TECHNICAL reweighted 0.25 -> 0.2941', near(noPerf.categories.TECHNICAL_SEO.effectiveWeight, 0.294118, 1e-4), `w=${noPerf.categories.TECHNICAL_SEO.effectiveWeight}`);
assert('score still bounded', noPerf.score >= 0 && noPerf.score <= 100, `score=${noPerf.score}`);

console.log('\n[6] Monotonicity fuzz — fixing any check may never lower the score');
let mono = true;
let worst = '';
const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
for (let trial = 0; trial < 200; trial++) {
  const rand = rng(trial * 7919 + 13);
  const checks = CATALOG.map((chk) => ({ ...chk, failedUnits: Math.floor(rand() * (chk.applicableUnits + 1)) }));
  const base = overallFromCategories(computeCategories({ checks, performance: GOOD_PERF }).categories);
  for (const chk of checks) {
    if (chk.failedUnits === 0) continue;
    const improved = checks.map((x) => (x.key === chk.key ? { ...x, failedUnits: x.failedUnits - 1 } : x));
    const after = overallFromCategories(computeCategories({ checks: improved, performance: GOOD_PERF }).categories);
    if (after < base - 1e-9) {
      mono = false;
      worst = `${chk.key}: ${base.toFixed(4)} -> ${after.toFixed(4)}`;
      break;
    }
  }
  if (!mono) break;
}
assert('monotonic across 200 randomised sites', mono, worst);

console.log('\n[7] Edge cases');
const empty = calculateUfuqScore({ checks: [], performance: null });
assert('empty input -> 0/F, all N/A', empty.score === 0 && empty.grade === 'F' && empty.summary.notApplicableCategories.length === 6);
const zeroDenom = calculateUfuqScore({ checks: CATALOG.map((x) => ({ ...x, applicableUnits: 0 })), performance: GOOD_PERF });
assert('applicableUnits=0 excluded, not counted as fail', zeroDenom.categories.TECHNICAL_SEO.applicable === false);
assert('PERFORMANCE still scores from metrics alone', zeroDenom.categories.PERFORMANCE.applicable === true && zeroDenom.categories.PERFORMANCE.score !== null);
const allFail = calculateUfuqScore({ checks: CATALOG.map((x) => ({ ...x, failedUnits: x.applicableUnits })), performance: { lighthouseScore: 0, field: { lcpMs: 30000, inpMs: 5000, cls: 3, ttfbMs: 20000 } } });
assert('total failure >= 0', allFail.score >= 0, `score=${allFail.score}`);
assert('total failure grade F', allFail.grade === 'F');
const muted = calculateUfuqScore({ checks: broken.map((x) => (x.severity === 'CRITICAL' ? { ...x, muted: true } : x)), performance: badPerf });
assert('muted criticals lift the cap', muted.categories.TECHNICAL_SEO.capApplied !== 59);

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
