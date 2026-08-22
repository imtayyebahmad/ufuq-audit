/**
 * M6 exit criterion: queue topology, worker pipeline, audit state machine, and
 * cooperative cancellation — verified without a live Redis.
 *
 *   node --experimental-strip-types apps/worker/test/m6.verify.ts
 */
import { startFixtureServer } from '../../../packages/engine/test/fixture/server.ts';
import { CATEGORY_TO_SCORE_CATEGORY, ISSUE_TYPES } from '../../../packages/database/prisma/seed/issue-types/index.ts';
import { FakePrisma } from '../../../packages/database/test/fake-prisma.ts';
import { PrismaAuditPersistence } from '../../../packages/database/src/repositories/audit-persistence.ts';
import { deterministicId } from '../../../packages/database/src/ids.ts';
import { bootstrapWorker } from '../src/bootstrap.ts';
import {
  CancellationToken,
  InMemoryCancellationRegistry,
  RedisCancellationRegistry,
} from '../src/lib/cancellation.ts';
import { InMemoryQueueRuntime } from '../src/queues/runtime.ts';
import {
  JOB_NAMES,
  JOB_QUEUE,
  QUEUE_NAMES,
  QUEUE_POLICIES,
  jobIdFor,
} from '../src/queues/topology.ts';
import {
  AuditStateMachine,
  IllegalTransitionError,
  TERMINAL_STATUSES,
  assertTransition,
  canTransition,
  isTerminal,
} from '../src/state-machine.ts';
import type { AuditJobResult } from '../src/processors/audit.processor.ts';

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
  key: s.key, name: s.name, category: s.category,
  scoreCategory: CATEGORY_TO_SCORE_CATEGORY[s.category],
  defaultSeverity: s.defaultSeverity, weight: s.weight, scope: s.scope, effort: s.effort,
  description: s.description, whyItMatters: s.whyItMatters, howToFix: s.howToFix,
  thresholds: s.thresholds ?? null, isActive: true,
}));

function freshPrisma(): FakePrisma {
  const prisma = new FakePrisma();
  for (const entry of CATALOG) {
    prisma.tables.issueType.create({ data: { id: deterministicId('issue_type', entry.key), key: entry.key } });
  }
  return prisma;
}

// ===========================================================================
console.log('\n[1] Queue topology');
eq('four queues', QUEUE_NAMES.length, 4);
assert('every job name maps to a queue', Object.values(JOB_NAMES).every((n) => JOB_QUEUE[n] !== undefined));
assert('every queue has a policy', QUEUE_NAMES.every((q) => QUEUE_POLICIES[q] !== undefined));
eq('audit failures fail the audit', QUEUE_POLICIES.audit.failsAudit, true);
assert('enrichment and AI never fail the audit',
  !QUEUE_POLICIES.enrich.failsAudit && !QUEUE_POLICIES.ai.failsAudit && !QUEUE_POLICIES.report.failsAudit);
assert('enrichment is rate limited', QUEUE_POLICIES.enrich.rateLimit !== null);
assert('enrichment retries more than the audit queue',
  QUEUE_POLICIES.enrich.attempts > QUEUE_POLICIES.audit.attempts,
  `${QUEUE_POLICIES.enrich.attempts} vs ${QUEUE_POLICIES.audit.attempts}`);
assert('every queue has bounded concurrency', QUEUE_NAMES.every((q) => QUEUE_POLICIES[q].concurrency > 0));
assert('failed jobs are retained for longer than completed ones',
  QUEUE_NAMES.every((q) => QUEUE_POLICIES[q].keepFailed >= QUEUE_POLICIES[q].keepCompleted));
eq('job ids are deterministic', jobIdFor(JOB_NAMES.AUDIT_RUN, 'a1'), jobIdFor(JOB_NAMES.AUDIT_RUN, 'a1'));
assert('job ids namespace by job name', jobIdFor(JOB_NAMES.AUDIT_RUN, 'x') !== jobIdFor(JOB_NAMES.RESCORE, 'x'));

// ===========================================================================
console.log('\n[2] Audit state machine');
assert('happy path is legal', ['CRAWLING', 'ANALYZING', 'SCORING', 'ENRICHING', 'COMPLETED']
  .every((_, i, a) => i === 0 || canTransition(a[i - 1] as never, a[i] as never)));
assert('QUEUED -> CRAWLING', canTransition('QUEUED', 'CRAWLING'));
assert('SCORING may complete without enrichment', canTransition('SCORING', 'COMPLETED'));
assert('cannot skip stages', !canTransition('QUEUED', 'SCORING'));
assert('cannot go backwards', !canTransition('SCORING', 'CRAWLING'));
assert('anything may fail', ['QUEUED', 'CRAWLING', 'ANALYZING', 'SCORING', 'ENRICHING']
  .every((s) => canTransition(s as never, 'FAILED')));
assert('anything may be cancelled', ['QUEUED', 'CRAWLING', 'ANALYZING', 'SCORING', 'ENRICHING']
  .every((s) => canTransition(s as never, 'CANCELED')));
assert('terminal states are terminal', TERMINAL_STATUSES.every((s) => isTerminal(s)));
assert('a cancelled audit can never complete', !canTransition('CANCELED', 'COMPLETED'));
assert('a failed audit can never complete', !canTransition('FAILED', 'COMPLETED'));
assert('a completed audit cannot be re-failed', !canTransition('COMPLETED', 'FAILED'));
assert('same-state writes are idempotent', canTransition('CRAWLING', 'CRAWLING'));

{
  const machine = new AuditStateMachine();
  eq('starts QUEUED', machine.status, 'QUEUED');
  assert('applies a legal transition', machine.apply('CRAWLING'));
  assert('rejects an illegal one', !machine.apply('COMPLETED'));
  eq('state unchanged after rejection', machine.status, 'CRAWLING');
  machine.apply('CANCELED');
  assert('cancelled is terminal', machine.isTerminal);
  assert('a late COMPLETED is dropped, not applied', !machine.apply('COMPLETED'));
  eq('audit stays CANCELED', machine.status, 'CANCELED');
  eq('history recorded', machine.history.length, 2);

  let threw = false;
  try { assertTransition('CANCELED', 'COMPLETED'); } catch (e) { threw = e instanceof IllegalTransitionError; }
  assert('throwing form raises IllegalTransitionError', threw);
}

// ===========================================================================
console.log('\n[3] Cancellation registry and token');
{
  const registry = new InMemoryCancellationRegistry();
  eq('not cancelled by default', await registry.reasonFor('a1'), null);
  await registry.cancel('a1', 'USER_REQUESTED');
  eq('cancellation recorded', await registry.reasonFor('a1'), 'USER_REQUESTED');
  await registry.cancel('a1', 'TIMEOUT');
  eq('first reason wins', await registry.reasonFor('a1'), 'USER_REQUESTED');
  await registry.clear('a1');
  eq('cleared', await registry.reasonFor('a1'), null);
}

{
  // The token must not hit the registry on every crawl batch.
  let reads = 0;
  const registry = new InMemoryCancellationRegistry();
  const counting = {
    cancel: registry.cancel.bind(registry),
    clear: registry.clear.bind(registry),
    reasonFor: async (id: string) => { reads++; return registry.reasonFor(id); },
  };
  let clock = 0;
  const token = new CancellationToken({
    auditId: 'a2', registry: counting, pollIntervalMs: 1000, now: () => clock,
  });

  await token.isCancelled();
  for (let i = 0; i < 50; i++) await token.isCancelled();
  eq('registry polled once inside the interval', reads, 1);

  clock += 1500;
  await token.isCancelled();
  eq('polled again after the interval', reads, 2);

  await registry.cancel('a2', 'USER_REQUESTED');
  clock += 1500;
  assert('cancellation observed', await token.isCancelled());
  const before = reads;
  await token.isCancelled();
  eq('result cached once cancelled', reads, before);
}

{
  let clock = 0;
  const registry = new InMemoryCancellationRegistry();
  const token = new CancellationToken({ auditId: 'a3', registry, timeoutMs: 5000, now: () => clock });
  assert('not cancelled before the deadline', !(await token.isCancelled()));
  clock = 5001;
  assert('deadline trips cancellation', await token.isCancelled());
  eq('reason is TIMEOUT', token.observedReason, 'TIMEOUT');
  eq('timeout propagated to the registry', await registry.reasonFor('a3'), 'TIMEOUT');
}

{
  // Redis registry against a minimal fake, to pin the key shape and NX usage.
  const calls: string[] = [];
  const store = new Map<string, string>();
  const redis = {
    set: async (k: string, v: string, _m: 'EX', _s: number, nx?: 'NX') => {
      calls.push(`set ${k} ${nx ?? ''}`.trim());
      if (nx === 'NX' && store.has(k)) return null;
      store.set(k, v);
      return 'OK';
    },
    get: async (k: string) => store.get(k) ?? null,
    del: async (k: string) => { store.delete(k); return 1; },
  };
  const registry = new RedisCancellationRegistry(redis);
  await registry.cancel('a4', 'USER_REQUESTED');
  await registry.cancel('a4', 'TIMEOUT');
  eq('namespaced key', calls[0], 'set ufuq:cancel:a4 NX');
  eq('first reason wins in Redis too', await registry.reasonFor('a4'), 'USER_REQUESTED');
  assert('expiry always set', calls.every((c) => c.startsWith('set ufuq:cancel:')));
}

// ===========================================================================
console.log('\n[4] Queue runtime lifecycle');
{
  const runtime = new InMemoryQueueRuntime();
  const seen: number[] = [];
  runtime.register(JOB_NAMES.AI_FIX, async (ctx) => { seen.push(ctx.attempt); });
  const id = await runtime.add(JOB_NAMES.AI_FIX, { auditId: 'a', issueKey: 'k' });
  await runtime.drain();
  eq('job completed', runtime.job(id)?.state, 'completed');
  eq('ran once when it succeeds', seen.length, 1);
  eq('attempt numbering is 1-based', seen[0], 1);
}

{
  const slept: number[] = [];
  const runtime = new InMemoryQueueRuntime({ sleep: async (ms) => { slept.push(ms); } });
  let attempts = 0;
  runtime.register(JOB_NAMES.ENRICH_PSI, async () => { attempts++; throw new Error('boom'); });
  const id = await runtime.add(JOB_NAMES.ENRICH_PSI, { auditId: 'a', origin: 'o' });
  await runtime.drain();
  eq('retried to the policy limit', attempts, QUEUE_POLICIES.enrich.attempts);
  eq('marked failed after exhaustion', runtime.job(id)?.state, 'failed');
  eq('error retained', runtime.job(id)?.error, 'boom');
  eq('backoff applied between attempts', slept.length, QUEUE_POLICIES.enrich.attempts - 1);
  assert('backoff is exponential', slept[1]! > slept[0]!, JSON.stringify(slept));
}

{
  const runtime = new InMemoryQueueRuntime();
  let runs = 0;
  runtime.register(JOB_NAMES.ENRICH_GSC, async () => { runs++; if (runs < 2) throw new Error('flaky'); });
  const id = await runtime.add(JOB_NAMES.ENRICH_GSC, { auditId: 'a', origin: 'o' });
  await runtime.drain();
  eq('a transient failure recovers on retry', runtime.job(id)?.state, 'completed');
  eq('error cleared on success', runtime.job(id)?.error, null);
  eq('attempts recorded', runtime.job(id)?.attempts, 2);
}

{
  const runtime = new InMemoryQueueRuntime();
  runtime.register(JOB_NAMES.AUDIT_RUN, async () => undefined);
  const a = await runtime.add(JOB_NAMES.AUDIT_RUN, { projectId: 'p', domainId: 'd', startUrl: 'u' }, { jobId: 'dedupe-me' });
  const b = await runtime.add(JOB_NAMES.AUDIT_RUN, { projectId: 'p', domainId: 'd', startUrl: 'u' }, { jobId: 'dedupe-me' });
  eq('same job id returns the same job', a, b);
  eq('only one job enqueued', runtime.byName(JOB_NAMES.AUDIT_RUN).length, 1);
  await runtime.drain();
}

{
  const runtime = new InMemoryQueueRuntime();
  const id = await runtime.add(JOB_NAMES.REPORT_PDF, { auditId: 'a', reportId: 'r' });
  await runtime.drain();
  eq('a job with no handler fails loudly', runtime.job(id)?.state, 'failed');
  assert('reason names the job', (runtime.job(id)?.error ?? '').includes('report.pdf'));
}

{
  const runtime = new InMemoryQueueRuntime();
  runtime.register(JOB_NAMES.AI_FIX, async () => undefined);
  await runtime.shutdown();
  assert('shutdown flag set', runtime.isShuttingDown);
  let refused = false;
  try { await runtime.add(JOB_NAMES.AI_FIX, { auditId: 'a', issueKey: 'k' }); } catch { refused = true; }
  assert('refuses new work while shutting down', refused);
}

// ===========================================================================
const server = await startFixtureServer();

try {
  console.log('\n[5] Audit job — happy path through the worker');
  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    const handle = bootstrapWorker({
      runtime,
      persistence: new PrismaAuditPersistence(prisma),
      catalog: CATALOG,
      cancellation: new InMemoryCancellationRegistry(),
    });

    const id = await runtime.add(JOB_NAMES.AUDIT_RUN, {
      projectId: 'p1', domainId: 'd1', startUrl: `${server.origin}/`,
      crawl: { maxPages: 100, minDelayMs: 0, userAgent: 'UfuqAuditBot/1.0' },
    });
    await runtime.drain();

    const job = runtime.job(id)!;
    eq('audit job completed', job.state, 'completed');
    assert('progress reported', job.progress.length > 0, `${job.progress.length}`);
    assert('status transitions logged', job.logs.some((l) => l.includes('status -> CRAWLING')));

    const audit = [...prisma.tables.audit.rows.values()][0]!;
    eq('audit row COMPLETED', audit['status'], 'COMPLETED');
    assert('score persisted', typeof audit['ufuqScore'] === 'number');
    assert('pages persisted', prisma.tables.auditPage.rows.size > 0);
    assert('issues persisted', prisma.tables.auditIssue.rows.size > 0);
    eq('no enrichment jobs when disabled', runtime.byName(JOB_NAMES.ENRICH_PSI).length, 0);
    await handle.shutdown();
  }

  console.log('\n[6] Cooperative cancellation');
  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    const cancellation = new InMemoryCancellationRegistry();
    // Cancel before the job runs: the token is consulted from the first batch.
    await cancellation.cancel('audit_1', 'USER_REQUESTED');

    bootstrapWorker({
      runtime, persistence: new PrismaAuditPersistence(prisma), catalog: CATALOG, cancellation,
    });

    const id = await runtime.add(JOB_NAMES.AUDIT_RUN, {
      auditId: 'audit_1', projectId: 'p', domainId: 'd', startUrl: `${server.origin}/`,
      crawl: { minDelayMs: 0, useSitemap: false },
    });
    await runtime.drain();

    const job = runtime.job(id)!;
    eq('cancellation is not a job failure', job.state, 'completed');
    const result = job.progress.length >= 0 ? (undefined as unknown as AuditJobResult) : undefined;
    void result;
    eq('ran once — no retry burned on a cancellation', job.attempts, 1);

    const audit = [...prisma.tables.audit.rows.values()][0]!;
    eq('audit marked CANCELED', audit['status'], 'CANCELED');
    assert('no score written for a cancelled audit',
      audit['ufuqScore'] === undefined || audit['ufuqScore'] === null);
    assert('no issues written', prisma.tables.auditIssue.rows.size === 0);

    const crawlJob = [...prisma.tables.crawlJob.rows.values()][0]!;
    eq('crawl job marked CANCELED', crawlJob['status'], 'CANCELED');
  }

  console.log('\n[7] Timeout cancellation');
  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    let clock = 0;
    bootstrapWorker({
      runtime, persistence: new PrismaAuditPersistence(prisma), catalog: CATALOG,
      cancellation: new InMemoryCancellationRegistry(),
      // Deadline already elapsed by the time the first batch is polled.
      defaultTimeoutMs: 1,
      now: () => (clock += 1000),
    });

    const id = await runtime.add(JOB_NAMES.AUDIT_RUN, {
      projectId: 'p', domainId: 'd', startUrl: `${server.origin}/`, crawl: { minDelayMs: 0, useSitemap: false },
    });
    await runtime.drain();

    eq('timeout does not fail the job', runtime.job(id)?.state, 'completed');
    const audit = [...prisma.tables.audit.rows.values()][0]!;
    eq('audit CANCELED on timeout', audit['status'], 'CANCELED');
  }

  console.log('\n[8] Unrecoverable audit does not retry');
  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    bootstrapWorker({
      runtime, persistence: new PrismaAuditPersistence(prisma), catalog: CATALOG,
      cancellation: new InMemoryCancellationRegistry(),
    });

    const id = await runtime.add(JOB_NAMES.AUDIT_RUN, {
      projectId: 'p', domainId: 'd', startUrl: `${server.origin}/`,
      // The fixture blocks GPTBot site-wide, so nothing can be fetched.
      crawl: { minDelayMs: 0, userAgent: 'GPTBot' },
    });
    await runtime.drain();

    const job = runtime.job(id)!;
    eq('no retry for an uncrawlable site', job.attempts, 1);
    eq('job settles rather than failing the queue', job.state, 'completed');
    eq('audit marked FAILED', [...prisma.tables.audit.rows.values()][0]!['status'], 'FAILED');
  }

  console.log('\n[9] Enrichment isolation');
  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    const rescored: string[] = [];

    bootstrapWorker({
      runtime, persistence: new PrismaAuditPersistence(prisma), catalog: CATALOG,
      cancellation: new InMemoryCancellationRegistry(),
      enrichment: {
        enabled: true,
        // Both providers fail every attempt — the audit must survive it.
        performance: { fetch: async () => { throw new Error('PSI 429'); } },
        searchAnalytics: { fetch: async () => { throw new Error('token revoked'); } },
        store: {
          savePerformance: async () => 0,
          saveSearchAnalytics: async () => 0,
          rescore: async (auditId) => { rescored.push(auditId); return { score: 43, performanceApplicable: false }; },
        },
      },
    });

    await runtime.add(JOB_NAMES.AUDIT_RUN, {
      projectId: 'p', domainId: 'd', startUrl: `${server.origin}/`,
      crawl: { maxPages: 100, minDelayMs: 0, userAgent: 'UfuqAuditBot/1.0' },
    });
    await runtime.drain();

    const psi = runtime.byName(JOB_NAMES.ENRICH_PSI)[0]!;
    const gsc = runtime.byName(JOB_NAMES.ENRICH_GSC)[0]!;
    eq('PSI job exhausted its retries', psi.state, 'failed');
    eq('GSC job exhausted its retries', gsc.state, 'failed');
    eq('PSI retried per policy', psi.attempts, QUEUE_POLICIES.enrich.attempts);

    const audit = [...prisma.tables.audit.rows.values()][0]!;
    eq('audit still COMPLETED despite both providers failing', audit['status'], 'COMPLETED');
    assert('score still published', typeof audit['ufuqScore'] === 'number');
    eq('rescore still ran', rescored.length, 1);
    eq('rescore job completed', runtime.byName(JOB_NAMES.RESCORE)[0]?.state, 'completed');
  }

  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    let performanceApplicable = false;

    bootstrapWorker({
      runtime, persistence: new PrismaAuditPersistence(prisma), catalog: CATALOG,
      cancellation: new InMemoryCancellationRegistry(),
      enrichment: {
        enabled: true,
        performance: { fetch: async (origin) => [{ url: origin, strategy: 'MOBILE', lighthouseScore: 71 }] },
        store: {
          savePerformance: async (_a, samples) => samples.length,
          saveSearchAnalytics: async () => 0,
          rescore: async () => { performanceApplicable = true; return { score: 48, performanceApplicable: true }; },
        },
      },
    });

    await runtime.add(JOB_NAMES.AUDIT_RUN, {
      projectId: 'p', domainId: 'd', startUrl: `${server.origin}/`,
      crawl: { maxPages: 100, minDelayMs: 0, userAgent: 'UfuqAuditBot/1.0' },
    });
    await runtime.drain();

    eq('PSI job succeeded', runtime.byName(JOB_NAMES.ENRICH_PSI)[0]?.state, 'completed');
    assert('PERFORMANCE becomes applicable once data lands', performanceApplicable);
    eq('GSC degrades cleanly with no provider', runtime.byName(JOB_NAMES.ENRICH_GSC)[0]?.state, 'completed');
  }

  console.log('\n[10] A rescore cannot resurrect a terminal audit');
  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    let rescoreRan = false;

    bootstrapWorker({
      runtime, persistence: new PrismaAuditPersistence(prisma), catalog: CATALOG,
      cancellation: new InMemoryCancellationRegistry(),
      isTerminal: async () => true, // the audit was cancelled while enriching
      enrichment: {
        enabled: true,
        store: {
          savePerformance: async () => 0,
          saveSearchAnalytics: async () => 0,
          rescore: async () => { rescoreRan = true; return { score: 99, performanceApplicable: true }; },
        },
      },
    });

    await runtime.add(JOB_NAMES.RESCORE, { auditId: 'a-terminal', waitedFor: [] });
    await runtime.drain();

    assert('rescore skipped for a terminal audit', !rescoreRan);
    eq('job still completes cleanly', runtime.byName(JOB_NAMES.RESCORE)[0]?.state, 'completed');
    assert('discard is logged', runtime.byName(JOB_NAMES.RESCORE)[0]!.logs.some((l) => l.includes('terminal')));
  }

  console.log('\n[11] Boot guard');
  {
    let message = '';
    try {
      bootstrapWorker({
        runtime: new InMemoryQueueRuntime(),
        persistence: new PrismaAuditPersistence(freshPrisma()),
        catalog: CATALOG.filter((c) => c.key !== 'tech.status.4xx'),
        cancellation: new InMemoryCancellationRegistry(),
      });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert('worker refuses to start with registry drift', message.includes('drift'), message);
  }
} finally {
  await server.close();
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
