/**
 * M5 exit criterion: the persistence layer stores a complete audit, and the
 * Postgres store behaves identically to the in-memory one.
 *
 *   node --experimental-strip-types packages/database/test/m5.verify.ts
 *
 * Runs without a database. See fake-prisma.ts for exactly what that does and
 * does not prove.
 */
import { InMemoryCrawlStore } from '../../engine/src/crawler/store.ts';
import { Crawler } from '../../engine/src/crawler/crawl.ts';
import { runAudit } from '../../engine/src/pipeline/run-audit.ts';
import { CATEGORY_TO_SCORE_CATEGORY, ISSUE_TYPES } from '../prisma/seed/issue-types/index.ts';
import { auditIssueId, auditPageId, crawlUrlId, deterministicId } from '../src/ids.ts';
import { PrismaAuditPersistence } from '../src/repositories/audit-persistence.ts';
import { CLAIM_CRAWL_URLS_SQL, PrismaCrawlStore } from '../src/stores/prisma-crawl-store.ts';
import { startFixtureServer } from '../../engine/test/fixture/server.ts';
import { FakePrisma } from './fake-prisma.ts';
import { runStoreContract } from './store-contract.ts';

let failures = 0;
function assert(name: string, cond: boolean, detail = '') {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failures++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = Object.is(actual, expected);
  assert(name, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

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

/** IssueType rows as the seed would have written them. */
function seedIssueTypes(prisma: FakePrisma) {
  for (const entry of CATALOG) {
    prisma.tables.issueType.create({ data: { id: deterministicId('issue_type', entry.key), key: entry.key } });
  }
}

// ===========================================================================
console.log('\n[1] Deterministic IDs');
eq('cuid shape', deterministicId('a', 'b').length, 25);
assert('starts with c', deterministicId('a', 'b').startsWith('c'));
assert('stable across calls', deterministicId('x', 'y') === deterministicId('x', 'y'));
assert('distinct inputs, distinct ids', deterministicId('x', 'y') !== deterministicId('y', 'x'));
assert('namespaced by entity', crawlUrlId('j', 'h') !== auditPageId('j', 'h'));
assert('base36 alphabet only', /^c[0-9a-z]{24}$/.test(deterministicId('some', 'input')));
{
  const ids = new Set<string>();
  for (let i = 0; i < 20_000; i++) ids.add(crawlUrlId('job', `hash-${i}`));
  eq('no collisions across 20k ids', ids.size, 20_000);
}

console.log('\n[2] Claim SQL');
assert('uses SKIP LOCKED', CLAIM_CRAWL_URLS_SQL.includes('FOR UPDATE SKIP LOCKED'));
assert('is bounded by LIMIT', /LIMIT \$2/.test(CLAIM_CRAWL_URLS_SQL));
assert('binds parameters rather than interpolating', CLAIM_CRAWL_URLS_SQL.includes('$1') && !CLAIM_CRAWL_URLS_SQL.includes('${'));
assert('filters to one crawl job', CLAIM_CRAWL_URLS_SQL.includes('"crawlJobId" = $1'));
assert('claims only PENDING rows', CLAIM_CRAWL_URLS_SQL.includes(`"status" = 'PENDING'`));
assert('returns the claimed rows', CLAIM_CRAWL_URLS_SQL.includes('RETURNING *'));
assert('sorts orphans last', CLAIM_CRAWL_URLS_SQL.includes('WHEN "depth" < 0 THEN 2147483647'));
assert('targets the mapped table name', CLAIM_CRAWL_URLS_SQL.includes('"crawl_urls"'));

// ===========================================================================
console.log('\n[3] CrawlStore contract — InMemoryCrawlStore');
await runStoreContract({ name: 'memory', create: async () => new InMemoryCrawlStore() }, assert);

console.log('\n[4] CrawlStore contract — PrismaCrawlStore (fake client)');
let jobSeq = 0;
await runStoreContract(
  { name: 'prisma', create: async () => new PrismaCrawlStore(new FakePrisma(), `job-${++jobSeq}`) },
  assert,
);

console.log('\n[5] Postgres-specific store behaviour');
{
  const prisma = new FakePrisma();
  const store = new PrismaCrawlStore(prisma, 'job-lock');
  await store.enqueue([
    { url: 'https://x.test/a', urlHash: 'a'.repeat(64), depth: 1, discoverySource: 'SEED', discoveredFromHash: null },
    { url: 'https://x.test/b', urlHash: 'b'.repeat(64), depth: 2, discoverySource: 'SEED', discoveredFromHash: null },
  ]);

  // Another worker holds the shallowest row. SKIP LOCKED must step over it
  // rather than block — that is the entire reason for the raw statement.
  prisma.lockedIds.add(crawlUrlId('job-lock', 'a'.repeat(64)));
  const claimed = await store.claim(5);
  eq('SKIP LOCKED steps over a locked row', claimed.length, 1);
  eq('and returns the next one instead', claimed[0]?.depth, 2);

  const before = prisma.tables.crawlUrl.stats.statements;
  await store.enqueue([
    { url: 'https://x.test/c', urlHash: 'c'.repeat(64), depth: 1, discoverySource: 'SEED', discoveredFromHash: null },
  ]);
  assert('an all-new batch skips the improvement pass',
    prisma.tables.crawlUrl.stats.statements - before === 1,
    `${prisma.tables.crawlUrl.stats.statements - before} statements`);

  const twoJobs = new FakePrisma();
  const jobA = new PrismaCrawlStore(twoJobs, 'A');
  const jobB = new PrismaCrawlStore(twoJobs, 'B');
  const row = { url: 'https://x.test/same', urlHash: 'd'.repeat(64), depth: 1, discoverySource: 'SEED' as const, discoveredFromHash: null };
  await jobA.enqueue([row]);
  await jobB.enqueue([row]);
  eq('the same URL can exist in two crawl jobs', (await jobA.counts()).total, 1);
  eq('and they do not interfere', (await jobB.counts()).total, 1);
  eq('sharing one table', twoJobs.tables.crawlUrl.rows.size, 2);
}

// ===========================================================================
const server = await startFixtureServer();

try {
  console.log('\n[6] End-to-end: crawl -> extract -> rules -> score -> persist');
  const prisma = new FakePrisma();
  seedIssueTypes(prisma);

  const project = prisma.tables.audit; // placeholder table access keeps types honest
  void project;

  const persistence = new PrismaAuditPersistence(prisma);
  const statuses: string[] = [];

  const result = await runAudit({
    audit: { projectId: 'proj_1', domainId: 'dom_1', startUrl: `${server.origin}/` },
    crawl: { startUrl: `${server.origin}/`, maxPages: 100, minDelayMs: 0, userAgent: 'UfuqAuditBot/1.0', fetchOptions: { maxRetries: 0 } },
    persistence,
    catalog: CATALOG,
    onStatus: (s) => statuses.push(s),
  });

  console.log(`        audit=${result.auditId} score=${result.score.score} (${result.score.grade})`);
  console.log(`        pages written=${result.pagesWritten} issues written=${result.issuesWritten} in ${result.durationMs}ms`);
  console.log(`        statuses: ${statuses.join(' -> ')}`);

  eq('status transitions in order', statuses.join(','), 'CRAWLING,ANALYZING,SCORING');
  eq('one audit row', prisma.tables.audit.rows.size, 1);
  eq('one crawl job row', prisma.tables.crawlJob.rows.size, 1);

  const audit = [...prisma.tables.audit.rows.values()][0]!;
  eq('audit COMPLETED', audit['status'], 'COMPLETED');
  eq('score persisted', audit['ufuqScore'], result.score.score);
  eq('grade persisted', audit['grade'], result.score.grade);
  assert('category scores persisted', typeof audit['technicalScore'] === 'number' && typeof audit['geoScore'] === 'number');
  assert('score breakdown persisted', audit['scoreBreakdown'] !== undefined && audit['scoreBreakdown'] !== null);
  assert('severity counts persisted', typeof audit['criticalCount'] === 'number');
  assert('completedAt set', audit['completedAt'] instanceof Date);
  assert('durationMs recorded', (audit['durationMs'] as number) >= 0);
  eq('engine version stamped', audit['engineVersion'], '0.1.0');

  const job = [...prisma.tables.crawlJob.rows.values()][0]!;
  eq('crawl job completed', job['status'], 'COMPLETED');
  eq('urlsFetched recorded', job['urlsFetched'], result.summary.fetched);
  assert('bytesFetched stored as BigInt', typeof job['bytesFetched'] === 'bigint');
  assert('robots status recorded', job['robotsTxtStatus'] === 200);
  assert('sitemap count recorded', (job['sitemapUrlCount'] as number) > 0);

  console.log('\n[7] CrawlUrl + AuditPage rows');
  eq('every crawled URL persisted', prisma.tables.crawlUrl.rows.size, result.summary.discovered);
  eq('every HTML page persisted', prisma.tables.auditPage.rows.size, result.pagesWritten);
  eq('pages written matches extraction', result.pagesWritten, result.site.pages.length);

  const homepage = [...prisma.tables.auditPage.rows.values()].find((r) => String(r['path']) === '/')!;
  assert('page row exists for the homepage', homepage !== undefined);
  eq('page id is derived from the audit + hash', homepage['id'], auditPageId(result.auditId, String(homepage['urlHash'])));
  eq('page links back to its crawl URL', homepage['crawlUrlId'], crawlUrlId(result.crawlJobId, String(homepage['urlHash'])));
  assert('title persisted', typeof homepage['title'] === 'string' && (homepage['title'] as string).length > 0);
  assert('array column persisted', Array.isArray(homepage['h1s']));
  assert('json column persisted', typeof homepage['ogTags'] === 'object');
  assert('heading outline persisted', Array.isArray(homepage['headingOutline']));
  assert('content hash persisted', typeof homepage['contentHash'] === 'string');
  assert('cross-page fact persisted', typeof homepage['internalLinksIn'] === 'number');

  const blocked = [...prisma.tables.crawlUrl.rows.values()].find((r) => String(r['url']).includes('/blocked/'));
  eq('robots-blocked URL persisted with its status', blocked?.['status'], 'BLOCKED_BY_ROBOTS');
  assert('no AuditPage for a URL that returned no HTML',
    ![...prisma.tables.auditPage.rows.values()].some((r) => String(r['url']).includes('/blocked/')));

  const withProvenance = [...prisma.tables.crawlUrl.rows.values()].find((r) => r['discoveredFromHash'] !== null && r['discoveredFromHash'] !== undefined)!;
  assert('link provenance persisted', withProvenance !== undefined);
  eq('FK id matches the derived id of the parent',
    withProvenance['discoveredFromId'],
    crawlUrlId(result.crawlJobId, String(withProvenance['discoveredFromHash'])));

  console.log('\n[8] AuditIssue + AuditIssuePage rows');
  eq('one issue row per finding', prisma.tables.auditIssue.rows.size, result.issuesWritten);
  eq('issues match the engine', result.issuesWritten, result.engine.results.filter((r) => r.failedUnits > 0).length);

  const issues = [...prisma.tables.auditIssue.rows.values()];
  assert('every issue has a seeded IssueType id', issues.every((i) => typeof i['issueTypeId'] === 'string'));
  assert('issue ids are derived', issues.every((i) => i['id'] === auditIssueId(result.auditId, String(i['issueTypeKey']))));
  assert('every issue carries copy', issues.every((i) => String(i['title']).length > 0 && String(i['description']).length > 0));
  assert('sample URLs capped at 10', issues.every((i) => (i['sampleUrls'] as string[]).length <= 10));
  assert('all issues OPEN', issues.every((i) => i['status'] === 'OPEN'));

  const scoredIssue = issues.find((i) => (i['pointsRecoverable'] as number) > 0);
  assert('scoring figures carried onto issues', scoredIssue !== undefined);
  assert('priority rank carried across', scoredIssue?.['priorityRank'] !== undefined);
  assert('failure intensity carried across',
    issues.some((i) => (i['failureIntensity'] as number) > 0));

  const joins = [...prisma.tables.auditIssuePage.rows.values()];
  assert('per-URL join rows written', joins.length > 0, `${joins.length}`);
  const pageIds = new Set([...prisma.tables.auditPage.rows.keys()]);
  assert('every join row points at a real page', joins.every((j) => pageIds.has(String(j['pageId']))));
  const issueIds = new Set([...prisma.tables.auditIssue.rows.keys()]);
  assert('every join row points at a real issue', joins.every((j) => issueIds.has(String(j['issueId']))));
  assert('site-scope findings write no join rows',
    !joins.some((j) => String(j['pageId']).includes('site')));

  const noindexIssue = issues.find((i) => i['issueTypeKey'] === 'tech.indexability.noindex')!;
  const noindexJoins = joins.filter((j) => j['issueId'] === noindexIssue['id']);
  eq('join rows match the affected count', noindexJoins.length, noindexIssue['affectedUrlCount']);

  console.log('\n[9] Bulk-write efficiency');
  const stats = prisma.stats();
  console.log(`        statements=${stats.statements} rows=${stats.rowsWritten} largestBatch=${stats.largestBatch}`);
  console.log(`        pages: ${stats.perTable['auditPage']!.statements} stmt for ${stats.perTable['auditPage']!.rowsWritten} rows`);
  console.log(`        issues: ${stats.perTable['auditIssue']!.statements} stmt for ${stats.perTable['auditIssue']!.rowsWritten} rows`);
  console.log(`        joins: ${stats.perTable['auditIssuePage']!.statements} stmt for ${stats.perTable['auditIssuePage']!.rowsWritten} rows`);

  eq('all pages written in one statement', stats.perTable['auditPage']!.statements, 1);
  eq('all issues written in one statement', stats.perTable['auditIssue']!.statements, 1);
  eq('all join rows written in one statement', stats.perTable['auditIssuePage']!.statements, 1);
  assert('no per-row page inserts', stats.perTable['auditPage']!.statements < result.pagesWritten);
  assert('claim used the raw statement', prisma.rawQueries > 0, `${prisma.rawQueries}`);

  console.log('\n[10] Idempotency — re-persisting after a crash');
  const pagesBefore = prisma.tables.auditPage.rows.size;
  const issuesBefore = prisma.tables.auditIssue.rows.size;
  const joinsBefore = prisma.tables.auditIssuePage.rows.size;

  const repeatPages = await persistence.savePages(result.auditId, result.crawlJobId, result.site.pages);
  const repeatIssues = await persistence.saveIssues(result.auditId, [
    ...result.engine.results.filter((r) => r.failedUnits > 0).map((r) => ({
      issueTypeKey: r.key, category: 'TECHNICAL_SEO', scoreCategory: 'TECHNICAL_SEO', severity: 'WARNING',
      title: 't', description: 'd', impact: null, howToFix: null,
      applicableUrlCount: r.applicableUnits, affectedUrlCount: r.failedUnits,
      sampleUrls: [], evidence: null, weight: 1,
      pages: r.affected.map((a) => ({ url: a.url, urlHash: a.urlHash, evidence: null })),
    })),
  ]);

  eq('re-saving pages writes nothing new', repeatPages, 0);
  eq('re-saving issues writes nothing new', repeatIssues, 0);
  eq('page count unchanged', prisma.tables.auditPage.rows.size, pagesBefore);
  eq('issue count unchanged', prisma.tables.auditIssue.rows.size, issuesBefore);
  eq('join count unchanged', prisma.tables.auditIssuePage.rows.size, joinsBefore);

  console.log('\n[11] Failure paths');
  {
    const p = new FakePrisma();
    seedIssueTypes(p);
    const persistence2 = new PrismaAuditPersistence(p);
    let message = '';
    try {
      await runAudit({
        audit: { projectId: 'p', domainId: 'd', startUrl: `${server.origin}/` },
        // Crawl as a user-agent the fixture blocks site-wide: nothing is fetched.
        crawl: { startUrl: `${server.origin}/`, minDelayMs: 0, userAgent: 'GPTBot', fetchOptions: { maxRetries: 0 } },
        persistence: persistence2,
        catalog: CATALOG,
      });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert('an empty crawl fails the audit', message.includes('failed:'), message);
    const failed = [...p.tables.audit.rows.values()][0]!;
    eq('audit marked FAILED', failed['status'], 'FAILED');
    assert('failure reason recorded', String(failed['errorMessage']).length > 0);
    assert('no score written for a failed audit', failed['ufuqScore'] === undefined || failed['ufuqScore'] === null);
  }

  {
    const p = new FakePrisma(); // deliberately unseeded
    const persistence3 = new PrismaAuditPersistence(p);
    let message = '';
    try {
      await persistence3.saveIssues('audit_x', [{
        issueTypeKey: 'tech.status.4xx', category: 'TECHNICAL_SEO', scoreCategory: 'TECHNICAL_SEO',
        severity: 'ERROR', title: 't', description: 'd', impact: null, howToFix: null,
        applicableUrlCount: 1, affectedUrlCount: 1, sampleUrls: [], evidence: null, weight: 1, pages: [],
      }]);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert('unseeded IssueType fails loudly rather than dropping rows',
      message.includes('no seeded IssueType'), message);
  }

  {
    const p = new FakePrisma();
    seedIssueTypes(p);
    let message = '';
    try {
      await runAudit({
        audit: { projectId: 'p', domainId: 'd', startUrl: `${server.origin}/` },
        crawl: { startUrl: `${server.origin}/`, minDelayMs: 0 },
        persistence: new PrismaAuditPersistence(p),
        // A catalog missing a check must trip the drift guard before crawling.
        catalog: CATALOG.filter((c) => c.key !== 'tech.status.4xx'),
      });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert('drift guard runs before any crawl', message.includes('registry drift') || message.includes('drift'), message);
    eq('no audit row created when the guard trips', p.tables.audit.rows.size, 0);
  }

  console.log('\n[12] Resumability through the Prisma store');
  {
    const p = new FakePrisma();
    seedIssueTypes(p);
    const store = new PrismaCrawlStore(p, 'resume-job');
    let ticks = 0;
    const first = await new Crawler(
      { startUrl: `${server.origin}/`, maxPages: 100, minDelayMs: 0, useSitemap: false,
        fetchOptions: { maxRetries: 0 }, shouldStop: () => ++ticks > 3 },
      store,
    ).run();
    const afterFirst = await store.counts();
    assert('interrupted with work remaining', afterFirst.pending > 0, `${afterFirst.pending}`);

    await store.claim(2); // strand rows IN_PROGRESS, as a dying worker would
    eq('rows stranded', (await store.counts()).inProgress, 2);

    const second = await new Crawler(
      { startUrl: `${server.origin}/`, maxPages: 100, minDelayMs: 0, useSitemap: false, fetchOptions: { maxRetries: 0 } },
      store,
    ).run();
    const afterSecond = await store.counts();
    assert('resume detected', second.resumed === true);
    eq('stranded rows reclaimed', afterSecond.inProgress, 0);
    eq('frontier drained', afterSecond.pending, 0);
    assert('resumed run made progress', afterSecond.fetched > first.fetched, `${afterSecond.fetched} vs ${first.fetched}`);
  }
} finally {
  await server.close();
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
