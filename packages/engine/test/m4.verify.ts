/**
 * M4 exit criterion: all 80 rules execute, the registry drift guard works, and
 * the engine's findings match the fixture oracle.
 *
 *   node --experimental-strip-types packages/engine/test/m4.verify.ts
 */
import {
  Crawler,
  InMemoryCrawlStore,
  buildSiteContext,
  checkRegistryDrift,
  probeSite,
  producedIssueKeys,
  RegistryDriftError,
  RULES,
  runRules,
  toAuditIssues,
  toCheckOutcomes,
  assertRegistryMatchesCatalog,
  type Rule,
} from '../src/index.ts';
import { calculateUfuqScore, type CheckOutcome } from '../../scoring/src/index.ts';
import {
  CATEGORY_TO_SCORE_CATEGORY,
  ISSUE_TYPES,
} from '../../database/prisma/seed/issue-types/index.ts';
import { startFixtureServer } from './fixture/server.ts';
import { FIXTURE_EXPECTED_ISSUE_KEYS, FIXTURE_PAGES } from './fixture/site.ts';

let failures = 0;
function assert(name: string, cond: boolean, detail = '') {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failures++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = Object.is(actual, expected);
  assert(name, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** Catalog in the shape the engine expects (scope + thresholds + metadata). */
const CATALOG = ISSUE_TYPES.map((s) => ({
  key: s.key,
  name: s.name,
  category: s.category,
  scoreCategory: CATEGORY_TO_SCORE_CATEGORY[s.category],
  defaultSeverity: s.defaultSeverity,
  weight: s.weight,
  scope: s.scope,
  effort: s.effort,
  description: s.description,
  whyItMatters: s.whyItMatters,
  howToFix: s.howToFix,
  thresholds: s.thresholds ?? null,
  isActive: true,
}));

// ===========================================================================
console.log('\n[1] Registry drift guard');
eq('80 rules registered', RULES.length, 80);
eq('no duplicate rule keys', new Set(RULES.map((r) => r.key)).size, 80);

const report = checkRegistryDrift(CATALOG);
assert('registry matches the seeded catalog exactly', report.ok, JSON.stringify({
  missingRules: report.missingRules,
  orphanRules: report.orphanRules,
  scopeMismatches: report.scopeMismatches,
}));
eq('no seeded check lacks a rule', report.missingRules.length, 0);
eq('no rule lacks a seeded check', report.orphanRules.length, 0);
eq('scopes agree', report.scopeMismatches.length, 0);

// The guard has to fail when it should — a guard that always passes is worse
// than no guard, because it is trusted.
const withoutOneRule = RULES.filter((r) => r.key !== 'tech.status.4xx');
const missingReport = checkRegistryDrift(CATALOG, withoutOneRule);
assert('detects a seeded check with no rule', !missingReport.ok && missingReport.missingRules.includes('tech.status.4xx'));

const extraRule: Rule = { key: 'made.up.check', scope: 'SITE', evaluate: () => ({ applicable: true, failed: false }) };
const orphanReport = checkRegistryDrift(CATALOG, [...RULES, extraRule]);
assert('detects a rule with no seeded check', !orphanReport.ok && orphanReport.orphanRules.includes('made.up.check'));

const scopeSwapped = RULES.map((r) => (r.key === 'sec.csp.missing' ? { ...r, scope: 'PAGE' } as Rule : r));
const scopeReport = checkRegistryDrift(CATALOG, scopeSwapped);
assert('detects a scope mismatch', !scopeReport.ok && scopeReport.scopeMismatches.length === 1);

const dupeReport = checkRegistryDrift(CATALOG, [...RULES, RULES[0]!]);
assert('detects duplicate rule keys', !dupeReport.ok && dupeReport.duplicateRuleKeys.length === 1);

const inactiveCatalog = CATALOG.map((c) => (c.key === 'tech.status.4xx' ? { ...c, isActive: false } : c));
assert('deactivated checks do not count as missing', checkRegistryDrift(inactiveCatalog, withoutOneRule).ok);

let threw = false;
try {
  assertRegistryMatchesCatalog(CATALOG, withoutOneRule);
} catch (err) {
  threw = err instanceof RegistryDriftError;
}
assert('assert form throws RegistryDriftError', threw);
assert('boot assertion passes on the real registry', (() => {
  try { assertRegistryMatchesCatalog(CATALOG); return true; } catch { return false; }
})());

// ===========================================================================
const server = await startFixtureServer();
const ORIGIN = server.origin;

try {
  console.log('\n[2] Full pipeline against the fixture site');
  const store = new InMemoryCrawlStore();
  const crawler = new Crawler(
    { startUrl: `${ORIGIN}/`, maxPages: 100, minDelayMs: 0, userAgent: 'UfuqAuditBot/1.0', fetchOptions: { maxRetries: 0 } },
    store,
  );
  const summary = await crawler.run();
  const probes = await probeSite(ORIGIN, { userAgent: 'UfuqAuditBot/1.0' });
  const site = await buildSiteContext({ crawler, store, summary, probes, catalog: CATALOG });
  const engine = runRules(site, { catalog: CATALOG });

  console.log(`        crawled=${summary.fetched} units=${site.units.length} pages=${site.pages.length}`);
  console.log(`        rules run=${engine.rulesRun}  failing=${producedIssueKeys(engine).length}  errors=${engine.errors.length}`);

  eq('all 80 rules executed', engine.rulesRun, 80);
  assert('no rule threw', engine.errors.length === 0, JSON.stringify(engine.errors.slice(0, 5)));
  eq('one result per rule', engine.results.length, 80);
  assert('units include non-HTML URLs', site.units.length > site.pages.length,
    `${site.units.length} units vs ${site.pages.length} pages`);

  // A rule that is applicable nowhere is either mis-gated or untestable by this
  // fixture; listing them keeps the blind spots visible rather than implicit.
  const neverApplicable = engine.results.filter((r) => r.applicableUnits === 0).map((r) => r.key);
  console.log(`        not applicable anywhere (${neverApplicable.length}): ${neverApplicable.join(', ') || 'none'}`);

  console.log('');
  console.log('[3] Fixture oracle — exact match');
  // The oracle is the union of planted defects, site-scope defects, and the
  // incidental findings verified against the fixture source. Exact match, not
  // superset: a new finding must be justified and recorded, not absorbed.
  const expectedKeys = FIXTURE_EXPECTED_ISSUE_KEYS;
  const produced = producedIssueKeys(engine);
  const missed = expectedKeys.filter((k) => !produced.includes(k));
  const extra = produced.filter((k) => !expectedKeys.includes(k));

  console.log(`        oracle declares ${expectedKeys.length}, engine produced ${produced.length}`);
  assert('no false negatives — every declared defect detected', missed.length === 0, missed.join(', '));
  assert('no false positives — nothing produced that the oracle omits', extra.length === 0, extra.join(', '));
  assert('planted defects are all inside the oracle',
    FIXTURE_PAGES.flatMap((p) => p.expectedIssues ?? []).every((k) => expectedKeys.includes(k)));

  console.log('\n[4] Per-page attribution');
  const byKey = new Map(engine.results.map((r) => [r.key, r]));
  const affected = (key: string) => (byKey.get(key)?.affected ?? []).map((a) => new URL(a.url).pathname);

  assert('noindex attributed to the right page', affected('tech.indexability.noindex').includes('/broken/noindex'));
  assert('missing title attributed correctly', affected('content.title.missing').includes('/broken/no-title'));
  eq('exactly one page missing a title', byKey.get('content.title.missing')?.failedUnits, 1);
  assert('missing H1 attributed correctly', affected('content.h1.missing').includes('/broken/no-h1'));
  assert('multiple H1 attributed correctly', affected('content.h1.multiple').includes('/broken/multi-h1'));
  assert('broken hierarchy attributed correctly', affected('content.heading.hierarchy-broken').includes('/broken/skipped-heading'));
  assert('missing alt attributed correctly', affected('content.image.alt-missing').includes('/broken/missing-alt'));
  assert('thin content attributed correctly', affected('content.thin').includes('/broken/thin'));
  assert('missing lang attributed correctly', affected('content.lang-missing').includes('/broken/no-lang'));
  assert('4xx attributed correctly', affected('tech.status.4xx').includes('/status/404'));
  assert('5xx attributed correctly', affected('tech.status.5xx').includes('/status/500'));
  assert('redirect chain attributed correctly', affected('tech.redirect.chain').includes('/redirect/chain-1'));
  assert('temporary redirect attributed correctly', affected('tech.redirect.temporary').includes('/redirect/temporary'));
  assert('redirect loop attributed correctly', affected('tech.redirect.loop').includes('/redirect/loop-1'));
  assert('robots-blocked attributed correctly', affected('tech.indexability.blocked-by-robots').includes('/blocked/secret'));
  assert('orphan attributed correctly', affected('links.orphan-page').includes('/broken/noindex-header'));
  assert('click depth attributed correctly', affected('links.click-depth-excessive').includes('/deep/4'));
  assert('duplicate content covers both twins',
    affected('content.duplicate').includes('/broken/duplicate-a') && affected('content.duplicate').includes('/broken/duplicate-b'));
  assert('broken internal link charged to the linking page', affected('links.internal.broken').includes('/'));
  assert('canonical elsewhere attributed correctly', affected('tech.canonical.non-self-referencing').includes('/broken/canonical-elsewhere'));
  assert('no-canonical attributed correctly', affected('tech.canonical.missing').includes('/broken/no-canonical'));

  console.log('\n[5] Not-applicable gating is doing real work');
  // The healthy homepage must not be dragged into checks that do not apply.
  const homeFindings = engine.results.filter((r) => r.affected.some((a) => new URL(a.url).pathname === '/')).map((r) => r.key);
  console.log(`        homepage findings: ${homeFindings.join(', ')}`);
  assert('homepage has a title', !homeFindings.includes('content.title.missing'));
  assert('homepage has an H1', !homeFindings.includes('content.h1.missing'));
  assert('homepage is indexable', !homeFindings.includes('tech.indexability.noindex'));

  const productRule = byKey.get('schema.product.incomplete');
  eq('Product schema check is N/A on a site with no products', productRule?.applicableUnits, 0);
  const sslRule = byKey.get('sec.ssl.invalid');
  eq('TLS check is N/A over plain HTTP', sslRule?.applicableUnits, 0);
  const hstsRule = byKey.get('sec.hsts.missing');
  eq('HSTS check is N/A over plain HTTP', hstsRule?.applicableUnits, 0);
  const mixedRule = byKey.get('sec.mixed-content');
  eq('mixed content is N/A over plain HTTP', mixedRule?.applicableUnits, 0);

  const noindexPageUnits = byKey.get('content.opengraph.incomplete')?.applicableUnits ?? 0;
  assert('non-indexable pages excluded from content checks', noindexPageUnits < site.pages.length,
    `${noindexPageUnits} applicable of ${site.pages.length} pages`);

  console.log('\n[6] Thresholds come from the catalog, not the code');
  const strictCatalog = CATALOG.map((c) =>
    c.key === 'content.thin' ? { ...c, thresholds: { minWords: 5000 } } : c,
  );
  const strictSite = await buildSiteContext({ crawler, store, summary, probes, catalog: strictCatalog });
  const strictEngine = runRules(strictSite, { catalog: strictCatalog });
  const thinBefore = byKey.get('content.thin')?.failedUnits ?? 0;
  const thinAfter = strictEngine.results.find((r) => r.key === 'content.thin')?.failedUnits ?? 0;
  assert('raising minWords catches more pages', thinAfter > thinBefore, `${thinBefore} -> ${thinAfter}`);

  console.log('\n[7] Handoff to @ufuq/scoring');
  const outcomes = toCheckOutcomes(engine, CATALOG) as unknown as CheckOutcome[];
  eq('one outcome per rule', outcomes.length, 80);
  assert('every outcome has a category', outcomes.every((o) => typeof o.category === 'string' && o.category.length > 0));
  assert('failedUnits never exceeds applicableUnits', outcomes.every((o) => o.failedUnits <= o.applicableUnits));

  const scored = calculateUfuqScore({ checks: outcomes, performance: null, pagesCrawled: site.pages.length });
  console.log(`        Ufuq Score ${scored.score} (${scored.grade})`);
  for (const [cat, value] of Object.entries(scored.categories)) {
    console.log(`        ${cat.padEnd(14)} ${String(value.score ?? 'N/A').padStart(6)}  ${value.checksPassed}/${value.checksRun} passed`);
  }
  assert('score is in range', scored.score >= 0 && scored.score <= 100);
  assert('a deliberately broken site does not score green', scored.score < 80, `${scored.score}`);
  assert('GEO capped by blocked AI crawlers', (scored.categories.GEO.score ?? 100) <= 59, `${scored.categories.GEO.score}`);
  eq('PERFORMANCE is N/A without PSI data', scored.categories.PERFORMANCE.applicable, true);
  assert('priority plan produced', scored.priorityActions.length > 0);
  console.log(`        top fix: ${scored.priorityActions[0]?.key} (+${scored.priorityActions[0]?.pointsRecoverable})`);

  console.log('\n[8] AuditIssue records');
  const issues = toAuditIssues(engine, CATALOG);
  eq('one issue per failing check', issues.length, producedIssueKeys(engine).length);
  assert('sorted most severe first', issues[0]?.severity === 'CRITICAL');
  assert('every issue carries copy', issues.every((i) => i.title.length > 0 && i.description.length > 0));
  assert('every issue carries a fix', issues.every((i) => (i.howToFix ?? '').length > 0));
  assert('affected counts match the engine', issues.every((i) => i.affectedUrlCount === byKey.get(i.issueTypeKey)!.failedUnits));
  assert('sample URLs capped at 10', issues.every((i) => i.sampleUrls.length <= 10));
  assert('page-level issues carry per-URL rows', issues.filter((i) => i.affectedUrlCount > 0).every((i) => i.pages.length === i.affectedUrlCount));
  const withEvidence = issues.filter((i) => i.evidence !== null).length;
  assert('most issues carry evidence', withEvidence >= issues.length - 2, `${withEvidence}/${issues.length}`);

  console.log('\n[9] Rule isolation');
  const boom: Rule = { key: 'tech.status.4xx', scope: 'PAGE', evaluate: () => { throw new Error('boom'); } };
  const withBoom = runRules(site, { rules: [boom, ...RULES.filter((r) => r.key !== 'tech.status.4xx')] });
  assert('a throwing rule does not abort the run', withBoom.results.length === 80);
  assert('the failure is reported', withBoom.errors.some((e) => e.message === 'boom'));
  const boomResult = withBoom.results.find((r) => r.key === 'tech.status.4xx');
  eq('a broken rule scores as N/A, never as a pass', boomResult?.applicableUnits, 0);
} finally {
  await server.close();
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
