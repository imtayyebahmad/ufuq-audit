/**
 * M8 exit criterion: real PSI/GSC providers, the provisional -> final rescore
 * transition, and resilience against 429s and missing auth — all verified
 * without a live Google API key or a live database.
 *
 *   node --experimental-strip-types packages/integrations/test/m8.verify.ts
 */
import {
  AuthError,
  RateLimitedError,
  RequestError,
  TransientError,
  classifyHttpError,
  fetchPagespeedInsights,
  isNonRetryable,
  mapPsiResponse,
  parseRetryAfterMs,
  PageSpeedInsightsProvider,
  refreshAccessToken,
  querySearchAnalytics,
  SearchConsoleProvider,
  type PsiResponse,
} from '../src/index.ts';
import { decryptToken, DecryptionError, encryptToken, EncryptionKeyError } from '../../database/src/crypto.ts';
import { deterministicId } from '../../database/src/ids.ts';
import { PrismaGscCredentialsSource } from '../../database/src/repositories/gsc-credentials-source.ts';
import { PrismaEnrichmentStore } from '../../database/src/repositories/enrichment-store.ts';
import { PrismaAuditPersistence } from '../../database/src/repositories/audit-persistence.ts';
import { FakePrisma } from '../../database/test/fake-prisma.ts';
import { calculateUfuqScore, toAuditScoreFields, type CheckOutcome } from '../../scoring/src/index.ts';
import { CATEGORY_TO_SCORE_CATEGORY, ISSUE_TYPES } from '../../database/prisma/seed/issue-types/index.ts';
import { InMemoryQueueRuntime } from '../../../apps/worker/src/queues/runtime.ts';
import { NonRetryableError, wrapNonRetryable } from '../../../apps/worker/src/queues/runtime.ts';
import { JOB_NAMES, QUEUE_POLICIES } from '../../../apps/worker/src/queues/topology.ts';
import { bootstrapWorker } from '../../../apps/worker/src/bootstrap.ts';
import { InMemoryCancellationRegistry } from '../../../apps/worker/src/lib/cancellation.ts';
import { startFixtureServer } from '../../engine/test/fixture/server.ts';

let failures = 0;
function assert(name: string, cond: boolean, detail = '') {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failures++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = Object.is(actual, expected);
  assert(name, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function near(name: string, actual: number, expected: number, eps = 0.5) {
  assert(name, Math.abs(actual - expected) <= eps, `expected ~${expected}, got ${actual}`);
}
/**
 * Poll a real (non-simulated) async condition — used only where the test
 * exercises a genuine crawl against the fixture HTTP server, so a fixed
 * `setTimeout` guess would be racy against machine speed. Deterministic
 * synchronization (InMemoryQueueRuntime's own job-state inspection) is used
 * everywhere it is available; this is the fallback for the one place it
 * is not: waiting on `runtime.drain()`'s internal progress from the outside.
 */
async function waitUntil(condition: () => boolean, timeoutMs = 5000, intervalMs = 10): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`waitUntil: condition not met within ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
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

/** A minimal `fetch` fake: a queue of canned responses/throws, in call order. */
function fetchQueue(steps: Array<Response | (() => Response) | Error>): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  let i = 0;
  const impl = (async (input: string | URL | Request) => {
    calls.push(typeof input === 'string' ? input : input.toString());
    const step = steps[Math.min(i, steps.length - 1)];
    i++;
    if (step instanceof Error) throw step;
    return typeof step === 'function' ? step() : step;
  }) as typeof fetch;
  return { fetch: impl, calls };
}
function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

// ===========================================================================
console.log('\n[1] Error taxonomy');
eq('401 classifies as AuthError', classifyHttpError('X', 401, 'Unauthorized', null).name, 'AuthError');
eq('403 classifies as AuthError', classifyHttpError('X', 403, 'Forbidden', null).name, 'AuthError');
eq('429 classifies as RateLimitedError', classifyHttpError('X', 429, 'Too Many Requests', null).name, 'RateLimitedError');
eq('500 classifies as TransientError', classifyHttpError('X', 500, 'Internal', null).name, 'TransientError');
eq('503 classifies as TransientError', classifyHttpError('X', 503, 'Unavailable', null).name, 'TransientError');
eq('400 classifies as RequestError', classifyHttpError('X', 400, 'Bad Request', null).name, 'RequestError');
assert('AuthError is non-retryable', isNonRetryable(classifyHttpError('X', 401, '', null)));
assert('RequestError is non-retryable', isNonRetryable(classifyHttpError('X', 400, '', null)));
assert('RateLimitedError is retryable', !isNonRetryable(classifyHttpError('X', 429, '', null)));
assert('TransientError is retryable', !isNonRetryable(classifyHttpError('X', 500, '', null)));
assert('plain Error is retryable', !isNonRetryable(new Error('boom')));
assert('non-error values are retryable', !isNonRetryable('boom') && !isNonRetryable(null) && !isNonRetryable(undefined));

eq('Retry-After: delta seconds', parseRetryAfterMs('30'), 30_000);
eq('Retry-After: absent', parseRetryAfterMs(null), null);
{
  const now = () => Date.parse('2026-01-01T00:00:00Z');
  eq('Retry-After: HTTP-date', parseRetryAfterMs('Thu, 01 Jan 2026 00:00:10 GMT', now), 10_000);
}
eq('Retry-After: garbage', parseRetryAfterMs('not-a-date-or-number'), null);
{
  const rl = classifyHttpError('X', 429, '', '5') as RateLimitedError;
  eq('RateLimitedError carries retryAfterMs', rl.retryAfterMs, 5000);
}

// ===========================================================================
console.log('\n[2] PSI client');
{
  const { fetch, calls } = fetchQueue([]);
  let threw: unknown;
  try {
    await fetchPagespeedInsights('https://x.test/', 'mobile', { apiKey: null, fetchImpl: fetch });
  } catch (err) {
    threw = err;
  }
  assert('missing API key throws AuthError', threw instanceof AuthError);
  eq('no network call made for a missing key', calls.length, 0);
}
{
  const { fetch } = fetchQueue([json(401, { error: 'bad key' })]);
  let threw: unknown;
  try {
    await fetchPagespeedInsights('https://x.test/', 'mobile', { apiKey: 'k', fetchImpl: fetch });
  } catch (err) {
    threw = err;
  }
  assert('401 from PSI throws AuthError', threw instanceof AuthError);
}
{
  const { fetch } = fetchQueue([json(429, {}, { 'retry-after': '12' })]);
  let threw: unknown;
  try {
    await fetchPagespeedInsights('https://x.test/', 'mobile', { apiKey: 'k', fetchImpl: fetch });
  } catch (err) {
    threw = err;
  }
  assert('429 throws RateLimitedError', threw instanceof RateLimitedError);
  eq('retryAfterMs parsed from PSI 429', (threw as RateLimitedError).retryAfterMs, 12_000);
}
{
  const { fetch } = fetchQueue([json(503, {})]);
  let threw: unknown;
  try {
    await fetchPagespeedInsights('https://x.test/', 'mobile', { apiKey: 'k', fetchImpl: fetch });
  } catch (err) {
    threw = err;
  }
  assert('503 throws TransientError', threw instanceof TransientError);
}
{
  const { fetch } = fetchQueue([new TypeError('fetch failed: ECONNRESET')]);
  let threw: unknown;
  try {
    await fetchPagespeedInsights('https://x.test/', 'mobile', { apiKey: 'k', fetchImpl: fetch });
  } catch (err) {
    threw = err;
  }
  assert('a network-level throw is classified as TransientError, not a crash', threw instanceof TransientError);
}
{
  const { fetch, calls } = fetchQueue([json(200, { lighthouseResult: { categories: { performance: { score: 0.5 } } } })]);
  const res = await fetchPagespeedInsights('https://x.test/page', 'desktop', { apiKey: 'k', fetchImpl: fetch });
  assert('200 parses to a PsiResponse', res.lighthouseResult?.categories?.performance?.score === 0.5);
  assert('request carries the key and strategy', calls[0]!.includes('key=k') && calls[0]!.includes('strategy=desktop'));
  assert('request carries the target url', calls[0]!.includes(encodeURIComponent('https://x.test/page')));
}

// ===========================================================================
console.log('\n[3] PSI response mapping');
const FULL_PSI_RESPONSE: PsiResponse = {
  lighthouseResult: {
    lighthouseVersion: '12.2.0',
    categories: { performance: { score: 0.42 } },
    audits: {
      'first-contentful-paint': { numericValue: 1823 },
      'largest-contentful-paint': { numericValue: 4210 },
      'cumulative-layout-shift': { numericValue: 0.18 },
      'total-blocking-time': { numericValue: 610 },
      'speed-index': { numericValue: 5320 },
      interactive: { numericValue: 6100 },
      'server-response-time': { numericValue: 890 },
    },
  },
  loadingExperience: {
    overall_category: 'SLOW',
    metrics: {
      LARGEST_CONTENTFUL_PAINT_MS: { percentile: 4400, category: 'SLOW' },
      INTERACTION_TO_NEXT_PAINT: { percentile: 380, category: 'AVERAGE' },
      CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 22, category: 'AVERAGE' }, // CrUX: /100 -> 0.22
      FIRST_CONTENTFUL_PAINT_MS: { percentile: 2100, category: 'AVERAGE' },
      EXPERIMENTAL_TIME_TO_FIRST_BYTE: { percentile: 950, category: 'AVERAGE' },
    },
  },
};

{
  const mapped = mapPsiResponse('https://x.test/', 'mobile', FULL_PSI_RESPONSE);
  eq('lighthouse score scaled to 0-100', mapped.lighthouseScore, 42);
  eq('strategy normalised to uppercase', mapped.strategy, 'MOBILE');
  eq('lab LCP mapped', mapped.lab['lcpMs'], 4210);
  eq('lab TBT mapped', mapped.lab['tbtMs'], 610);
  eq('lab TTI mapped', mapped.lab['ttiMs'], 6100);
  eq('field LCP mapped', mapped.field['lcpMs'], 4400);
  eq('field INP mapped', mapped.field['inpMs'], 380);
  near('CrUX CLS percentile /100 undone', mapped.field['cls']!, 0.22, 0.001);
  eq('field source is per-URL', mapped.fieldSource, 'URL');
  eq('lighthouse version carried through', mapped.lighthouseVersion, '12.2.0');
}
{
  const originOnly: PsiResponse = {
    lighthouseResult: FULL_PSI_RESPONSE.lighthouseResult,
    originLoadingExperience: FULL_PSI_RESPONSE.loadingExperience,
  };
  const mapped = mapPsiResponse('https://x.test/new-page', 'mobile', originOnly);
  eq('falls back to origin field data when per-URL is absent', mapped.fieldSource, 'ORIGIN');
  eq('origin fallback still maps values', mapped.field['lcpMs'], 4400);
}
{
  const noField: PsiResponse = { lighthouseResult: FULL_PSI_RESPONSE.lighthouseResult };
  const mapped = mapPsiResponse('https://x.test/', 'mobile', noField);
  eq('no field data at all is reported honestly', mapped.fieldSource, 'NONE');
  eq('field values are null, not zero', mapped.field['lcpMs'], null);
}
{
  const empty = mapPsiResponse('https://x.test/', 'mobile', {});
  eq('a bare {} response maps to an all-null sample rather than throwing', empty.lighthouseScore, null);
  assert('every lab value is null', Object.values(empty.lab).every((v) => v === null));
}

// ===========================================================================
console.log('\n[4] PSI provider');
{
  const { fetch, calls } = fetchQueue([]);
  const provider = new PageSpeedInsightsProvider({ apiKey: null, fetchImpl: fetch });
  let threw: unknown;
  try {
    await provider.fetch('https://x.test', ['https://x.test/']);
  } catch (err) {
    threw = err;
  }
  assert('provider surfaces AuthError for a missing key', threw instanceof AuthError);
  eq('no network calls attempted', calls.length, 0);
}
{
  const { fetch, calls } = fetchQueue([
    json(200, { lighthouseResult: { categories: { performance: { score: 0.9 } } } }),
    json(200, { lighthouseResult: { categories: { performance: { score: 0.7 } } } }),
  ]);
  const provider = new PageSpeedInsightsProvider({ apiKey: 'k', fetchImpl: fetch });
  const samples = await provider.fetch('https://x.test', ['https://x.test/a', 'https://x.test/b']);
  eq('one sample per url', samples.length, 2);
  eq('calls made sequentially, one per url', calls.length, 2);
  eq('mobile is the default strategy', samples[0]!.strategy, 'MOBILE');
  eq('scores mapped independently per url', samples[1]!.lighthouseScore, 70);
}
{
  const { fetch } = fetchQueue([
    json(200, { lighthouseResult: { categories: { performance: { score: 0.5 } } } }),
    json(200, { lighthouseResult: { categories: { performance: { score: 0.5 } } } }),
  ]);
  const provider = new PageSpeedInsightsProvider({ apiKey: 'k', strategies: ['mobile', 'desktop'], fetchImpl: fetch });
  const samples = await provider.fetch('https://x.test', ['https://x.test/']);
  eq('multiple strategies produce multiple samples for one url', samples.length, 2);
  assert('both strategies represented', samples.some((s) => s.strategy === 'MOBILE') && samples.some((s) => s.strategy === 'DESKTOP'));
}

// ===========================================================================
console.log('\n[5] GSC OAuth token refresh');
{
  let threw: unknown;
  try {
    await refreshAccessToken({ refreshToken: 'rt', clientId: null, clientSecret: null });
  } catch (err) {
    threw = err;
  }
  assert('missing client credentials throws AuthError without a network call', threw instanceof AuthError);
}
{
  const { fetch, calls } = fetchQueue([text(400, JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }))]);
  let threw: unknown;
  try {
    await refreshAccessToken({ refreshToken: 'rt', clientId: 'id', clientSecret: 'secret', fetchImpl: fetch });
  } catch (err) {
    threw = err;
  }
  assert('invalid_grant is recognised as AuthError', threw instanceof AuthError);
  assert('message mentions reconnecting', (threw as Error).message.toLowerCase().includes('reconnect'));
  eq('one call made', calls.length, 1);
}
{
  const { fetch } = fetchQueue([json(429, {}, { 'retry-after': '3' })]);
  let threw: unknown;
  try {
    await refreshAccessToken({ refreshToken: 'rt', clientId: 'id', clientSecret: 'secret', fetchImpl: fetch });
  } catch (err) {
    threw = err;
  }
  assert('429 on the token endpoint is retryable', threw instanceof RateLimitedError);
}
{
  const { fetch, calls } = fetchQueue([json(200, { access_token: 'new-access', expires_in: 3600, token_type: 'Bearer' })]);
  const result = await refreshAccessToken({ refreshToken: 'rt', clientId: 'id', clientSecret: 'secret', fetchImpl: fetch });
  eq('access token parsed', result.access_token, 'new-access');
  eq('expires_in parsed', result.expires_in, 3600);
  eq('exactly one call made', calls.length, 1);
}
{
  const { fetch } = fetchQueue([json(200, { token_type: 'Bearer' })]); // missing access_token
  let threw: unknown;
  try {
    await refreshAccessToken({ refreshToken: 'rt', clientId: 'id', clientSecret: 'secret', fetchImpl: fetch });
  } catch (err) {
    threw = err;
  }
  assert('a malformed success body is rejected, not silently accepted', threw instanceof Error);
}

// ===========================================================================
console.log('\n[6] GSC Search Analytics client');
{
  const { fetch, calls } = fetchQueue([json(200, { rows: [{ keys: ['https://x.test/a'], clicks: 10, impressions: 100, ctr: 0.1, position: 4.2 }] })]);
  const rows = await querySearchAnalytics({ siteUrl: 'https://x.test/', accessToken: 'tok', startDate: '2026-01-01', endDate: '2026-01-28', fetchImpl: fetch });
  eq('rows parsed', rows.length, 1);
  eq('clicks parsed', rows[0]!.clicks, 10);
  assert('site url is percent-encoded into the path', calls[0]!.includes(encodeURIComponent('https://x.test/')));
}
{
  const { fetch } = fetchQueue([json(200, {})]); // property with no traffic
  const rows = await querySearchAnalytics({ siteUrl: 'https://x.test/', accessToken: 'tok', startDate: '2026-01-01', endDate: '2026-01-28', fetchImpl: fetch });
  eq('an empty {} response means zero rows, not an error', rows.length, 0);
}
{
  const { fetch } = fetchQueue([json(403, { error: { message: 'insufficient permission' } })]);
  let threw: unknown;
  try {
    await querySearchAnalytics({ siteUrl: 'https://x.test/', accessToken: 'tok', startDate: '2026-01-01', endDate: '2026-01-28', fetchImpl: fetch });
  } catch (err) {
    threw = err;
  }
  assert('403 (property not owned by this token) is AuthError', threw instanceof AuthError);
}

// ===========================================================================
console.log('\n[7] GSC provider');
{
  const provider = new SearchConsoleProvider({ credentials: { resolve: async () => null } });
  const rows = await provider.fetch('https://x.test');
  eq('no connected property yields an empty array, not an error', rows.length, 0);
}
{
  const { fetch, calls } = fetchQueue([json(200, { rows: [{ keys: ['/a'], clicks: 5, impressions: 50, ctr: 0.1, position: 3 }] })]);
  const now = () => new Date('2026-06-15T00:00:00Z');
  const provider = new SearchConsoleProvider({
    credentials: { resolve: async () => ({ siteUrl: 'sc-domain:x.test', accessToken: 'tok' }) },
    fetchImpl: fetch,
    now,
  });
  const rows = await provider.fetch('https://x.test');
  eq('rows mapped through', rows.length, 1);
  eq('page carried through', rows[0]!.page, '/a');
  eq('ctr carried through', rows[0]!.ctr, 0.1);
  assert('site url is percent-encoded', calls[0]!.includes(encodeURIComponent('sc-domain:x.test')));
}
{
  // Date window: default 28-day window ending 3 days before "now".
  let captured: { startDate: string; endDate: string } | null = null;
  const spyFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    captured = JSON.parse(String(init?.body ?? '{}'));
    return json(200, { rows: [] });
  }) as typeof fetch;
  const provider = new SearchConsoleProvider({
    credentials: { resolve: async () => ({ siteUrl: 'https://x.test/', accessToken: 'tok' }) },
    fetchImpl: spyFetch,
    now: () => new Date('2026-06-15T00:00:00Z'),
  });
  await provider.fetch('https://x.test');
  eq('end date respects the reporting lag', captured!.endDate, '2026-06-12');
  eq('start date is windowDays before the end date', captured!.startDate, '2026-05-15');
}

// ===========================================================================
console.log('\n[8] Token encryption (crypto.ts)');
const KEY = 'a'.repeat(64); // 32 bytes hex
{
  const enc = encryptToken('super-secret-refresh-token', KEY);
  assert('ciphertext does not contain the plaintext', !enc.includes('super-secret'));
  eq('round-trips exactly', decryptToken(enc, KEY), 'super-secret-refresh-token');
  assert('format is iv:authTag:ciphertext', enc.split(':').length === 3);
}
{
  let threw: unknown;
  try { encryptToken('x', null); } catch (err) { threw = err; }
  assert('missing key throws EncryptionKeyError', threw instanceof EncryptionKeyError);
}
{
  let threw: unknown;
  try { encryptToken('x', 'not-hex-and-wrong-length'); } catch (err) { threw = err; }
  assert('malformed key throws EncryptionKeyError', threw instanceof EncryptionKeyError);
}
{
  const enc = encryptToken('secret', KEY);
  const wrongKey = 'b'.repeat(64);
  let threw: unknown;
  try { decryptToken(enc, wrongKey); } catch (err) { threw = err; }
  assert('wrong key fails to decrypt (GCM auth tag)', threw instanceof DecryptionError);
}
{
  const enc = encryptToken('secret', KEY);
  const tampered = enc.slice(0, -4) + '0000';
  let threw: unknown;
  try { decryptToken(tampered, KEY); } catch (err) { threw = err; }
  assert('tampered ciphertext is rejected, not silently corrupted', threw instanceof DecryptionError);
}
eq('DecryptionError is non-retryable', isNonRetryable(new DecryptionError('x')), true);
eq('EncryptionKeyError is non-retryable', isNonRetryable(new EncryptionKeyError('x')), true);

// ===========================================================================
console.log('\n[9] NonRetryableError in the queue runtime');
{
  let threw = false;
  try { wrapNonRetryable(new AuthError('X', 'no key'), isNonRetryable); }
  catch (err) { threw = err instanceof NonRetryableError; }
  assert('wrapNonRetryable promotes a non-retryable error', threw);
}
{
  let rethrown: unknown;
  try { wrapNonRetryable(new TransientError('X', '503'), isNonRetryable); }
  catch (err) { rethrown = err; }
  assert('wrapNonRetryable passes transient errors through unchanged', rethrown instanceof TransientError);
}
{
  const slept: number[] = [];
  const runtime = new InMemoryQueueRuntime({ sleep: async (ms) => { slept.push(ms); } });
  let attempts = 0;
  runtime.register(JOB_NAMES.ENRICH_PSI, async () => {
    attempts++;
    wrapNonRetryable(new AuthError('PSI', 'no key'), isNonRetryable);
  });
  const id = await runtime.add(JOB_NAMES.ENRICH_PSI, { auditId: 'a', origin: 'o' });
  await runtime.drain();
  eq('a non-retryable failure runs exactly once', attempts, 1);
  eq('the queue policy would have allowed 5 attempts, but only 1 ran', QUEUE_POLICIES.enrich.attempts, 5);
  eq('no backoff sleep occurred', slept.length, 0);
  eq('job lands in failed', runtime.job(id)?.state, 'failed');
}

// ===========================================================================
const server = await startFixtureServer();

try {
  console.log('\n[10] enrich.processor.ts classifies real PSI failures correctly');
  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    const { fetch: psiFetch } = fetchQueue([json(401, { error: 'revoked key' })]);
    let attempts = 0;
    const countingFetch = (async (...args: Parameters<typeof fetch>) => { attempts++; return psiFetch(...args); }) as typeof fetch;

    bootstrapWorker({
      runtime, persistence: new PrismaAuditPersistence(prisma), catalog: CATALOG,
      cancellation: new InMemoryCancellationRegistry(),
      enrichment: {
        enabled: true,
        performance: new PageSpeedInsightsProvider({ apiKey: 'bad-key', fetchImpl: countingFetch }),
        store: {
          savePerformance: async () => 0,
          saveSearchAnalytics: async () => 0,
          rescore: async () => ({ score: 50, performanceApplicable: false }),
        },
      },
    });

    await runtime.add(JOB_NAMES.AUDIT_RUN, {
      projectId: 'p', domainId: 'd', startUrl: `${server.origin}/`,
      crawl: { maxPages: 100, minDelayMs: 0, userAgent: 'UfuqAuditBot/1.0' },
    });
    await runtime.drain();

    const psiJob = runtime.byName(JOB_NAMES.ENRICH_PSI)[0]!;
    eq('a 401 from PSI fails the job on the FIRST attempt', psiJob.attempts, 1);
    eq('only one real HTTP call made, not five', attempts, 1);
    eq('job failed (visible), not silently swallowed', psiJob.state, 'failed');
    const audit = [...prisma.tables.audit.rows.values()][0]!;
    eq('the audit itself still completed', audit['status'], 'COMPLETED');
  }

  console.log('\n[11] Provisional -> final rescore transition, end to end');
  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    // A genuinely severe PSI response — lighthouse score near zero and every
    // Core Web Vital far past "poor" — so the PERFORMANCE category's blended
    // score (75% metric / 25% rule-engine, per docs/SCORING.md §4) drops by
    // tens of points regardless of what the rule-only baseline already was.
    const { fetch: psiFetch } = fetchQueue([
      json(200, {
        lighthouseResult: {
          categories: { performance: { score: 0.03 } },
          audits: {
            'first-contentful-paint': { numericValue: 9000 },
            'largest-contentful-paint': { numericValue: 18000 },
            'cumulative-layout-shift': { numericValue: 0.95 },
            'total-blocking-time': { numericValue: 4000 },
            'speed-index': { numericValue: 18000 },
            'server-response-time': { numericValue: 6000 },
          },
        },
        loadingExperience: {
          overall_category: 'SLOW',
          metrics: {
            LARGEST_CONTENTFUL_PAINT_MS: { percentile: 19000, category: 'SLOW' },
            INTERACTION_TO_NEXT_PAINT: { percentile: 3000, category: 'SLOW' },
            CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 95, category: 'SLOW' },
            EXPERIMENTAL_TIME_TO_FIRST_BYTE: { percentile: 6000, category: 'SLOW' },
          },
        },
      }),
    ]);

    bootstrapWorker({
      runtime, persistence: new PrismaAuditPersistence(prisma), catalog: CATALOG,
      cancellation: new InMemoryCancellationRegistry(),
      isTerminal: async () => false,
      enrichment: {
        enabled: true,
        performance: new PageSpeedInsightsProvider({ apiKey: 'k', fetchImpl: psiFetch }),
        // No GSC provider configured: exercises the "not connected" degrade
        // path (§ alignment note 3) at the same time as the PSI success path.
        store: new PrismaEnrichmentStore(prisma),
      },
    });

    // Track every write to `performanceScore` — the persisted, unrounded
    // category float — across the audit's lifetime. This is the precise
    // signal for "did PSI data actually change the number", uncontaminated by
    // the overall `ufuqScore`'s rounding across all six blended categories.
    const audits: number[] = [];
    const perfScores: Array<number | null> = [];
    const originalUpdate = prisma.tables.audit.update.bind(prisma.tables.audit);
    prisma.tables.audit.update = ((args: Parameters<typeof originalUpdate>[0]) => {
      const row = originalUpdate(args);
      if (typeof row['ufuqScore'] === 'number') {
        audits.push(row['ufuqScore'] as number);
        perfScores.push((row['performanceScore'] as number | null) ?? null);
      }
      return row;
    }) as typeof originalUpdate;

    await runtime.add(JOB_NAMES.AUDIT_RUN, {
      projectId: 'p', domainId: 'd', startUrl: `${server.origin}/`,
      crawl: { maxPages: 100, minDelayMs: 0, userAgent: 'UfuqAuditBot/1.0' },
    });
    await runtime.drain();

    console.log(`        overall scores observed: ${audits.join(' -> ')}`);
    console.log(`        PERFORMANCE category scores observed: ${perfScores.join(' -> ')}`);
    assert('at least two score writes occurred (provisional, then rescored)', audits.length >= 2, `${audits.length}`);
    assert(
      'PERFORMANCE category score dropped substantially once real PSI data landed',
      perfScores[0]! - perfScores[perfScores.length - 1]! > 20,
      `${perfScores[0]} -> ${perfScores[perfScores.length - 1]}`,
    );

    const gscJob = runtime.byName(JOB_NAMES.ENRICH_GSC)[0]!;
    eq('GSC degrades cleanly with no provider configured', gscJob.state, 'completed');

    const psiJob = runtime.byName(JOB_NAMES.ENRICH_PSI)[0]!;
    eq('PSI job succeeded', psiJob.state, 'completed');

    const rescoreJobs = runtime.byName(JOB_NAMES.RESCORE);
    assert('rescore ran', rescoreJobs.length >= 1);
    assert('every rescore attempt completed', rescoreJobs.every((j) => j.state === 'completed'));

    const finalAudit = [...prisma.tables.audit.rows.values()][0]!;
    eq('audit reaches COMPLETED', finalAudit['status'], 'COMPLETED');
    assert('PERFORMANCE is applicable in the final score', (finalAudit['performanceScore'] as number | null) !== null);
    assert(
      'the overall Ufuq Score also moved (not just the category)',
      audits[audits.length - 1]! < audits[0]!,
      `${audits[0]} -> ${audits[audits.length - 1]}`,
    );

    const perfRows = [...prisma.tables.performanceMetrics.rows.values()];
    eq('exactly one performance sample persisted', perfRows.length, 1);
    eq('linked to the homepage AuditPage', typeof perfRows[0]!['pageId'], 'string');
  }

  console.log('\n[12] Rescore trigger mechanism: dedup while pending, re-triggerable once settled');
  {
    // This is the primitive the whole provisional -> final fix rests on:
    // `triggerRescore` (enrich.processor.ts) calls `queue.add(RESCORE, ...,
    // {jobId: deterministic})` from whichever provider settles, and relies on
    // the SAME job id being (a) deduplicated while a run is still pending —
    // so PSI and GSC settling close together enqueue exactly one job, not two
    // — and (b) reusable for a FRESH run once the prior one has completed —
    // so the provider that finishes second still gets to supersede a
    // premature rescore. Both properties are asserted directly here.
    //
    // A true wall-clock race between two providers landing at different real
    // times is NOT reproducible against `InMemoryQueueRuntime`: `drain()`
    // batches every job in a queue into one round via `Promise.all`, so two
    // same-queue jobs (PSI and GSC are both `enrich`) can never be observed
    // settling at different times within a single `drain()` call — the round
    // blocks on both together. That is a property of this harness's
    // round-synchronous scheduling, not a claim about the real BullMQ
    // adapter, which schedules each job's retries and completion fully
    // independently. bullmq-runtime.ts's own header already flags that
    // adapter as unverified for the related reason that a completed job's id
    // may not be immediately reusable there without `removeOnComplete`
    // tuning — this test cannot and does not resolve that; it proves the
    // mechanism works to the extent this harness can observe it.
    const runtime = new InMemoryQueueRuntime();
    let resolveFirst: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => { resolveFirst = resolve; });
    let runs = 0;
    runtime.register(JOB_NAMES.RESCORE, async () => {
      runs++;
      if (runs === 1) await gate; // hold the first run open
    });

    const idA = await runtime.add(JOB_NAMES.RESCORE, { auditId: 'a1', waitedFor: [] }, { jobId: 'rescore:a1' });
    const idB = await runtime.add(JOB_NAMES.RESCORE, { auditId: 'a1', waitedFor: [] }, { jobId: 'rescore:a1' });
    eq('a second trigger while the first is still pending dedupes to one job', idB, idA);
    eq('exactly one job exists so far', runtime.byName(JOB_NAMES.RESCORE).length, 1);

    // Nothing runs until drain() is called — start it, THEN release the gate,
    // matching how a real handler's in-flight work only actually proceeds
    // once the runtime is pumping the queue.
    const firstDrain = runtime.drain();
    resolveFirst!();
    await firstDrain;
    eq('one run occurred for the deduped pair', runs, 1);
    eq('the deduped job completed', runtime.job(idA)?.state, 'completed');

    // Now that the first run has settled, a provider finishing later (PSI
    // landing after GSC, in the real scenario) must still be able to trigger
    // a fresh rescore under the same id — this is what lets the second
    // provider's data supersede an earlier premature run.
    const idC = await runtime.add(JOB_NAMES.RESCORE, { auditId: 'a1', waitedFor: [] }, { jobId: 'rescore:a1' });
    await runtime.drain();
    eq('the job id is reused for a fresh run once the prior one completed', idC, idA);
    eq('a second, independent run occurred', runs, 2);
    eq('still only one job RECORD (reused id), not an accumulating history', runtime.byName(JOB_NAMES.RESCORE).length, 1);
  }

  console.log('\n[13] Cancellation still discards a stray rescore');
  {
    const prisma = freshPrisma();
    const runtime = new InMemoryQueueRuntime();
    bootstrapWorker({
      runtime, persistence: new PrismaAuditPersistence(prisma), catalog: CATALOG,
      cancellation: new InMemoryCancellationRegistry(),
      isTerminal: async (auditId) => {
        const row = [...prisma.tables.audit.rows.values()].find((r) => r['id'] === auditId);
        return row?.['status'] === 'CANCELED' || row?.['status'] === 'FAILED';
      },
      enrichment: {
        enabled: true,
        store: { savePerformance: async () => 0, saveSearchAnalytics: async () => 0, rescore: async () => ({ score: 1, performanceApplicable: false }) },
      },
    });
    // No performance/searchAnalytics provider: both degrade instantly and each
    // enqueue a rescore. Manually cancel the audit's row to simulate a
    // cancellation racing the enrichment jobs, then confirm rescore honours it.
    const auditId = 'manual-audit';
    prisma.tables.audit.create({ data: { id: auditId, projectId: 'p', domainId: 'd', status: 'CANCELED' } });
    await runtime.add(JOB_NAMES.ENRICH_PSI, { auditId, origin: 'https://x.test' });
    await runtime.add(JOB_NAMES.ENRICH_GSC, { auditId, origin: 'https://x.test' });
    await runtime.drain();

    const rescoreJob = runtime.byName(JOB_NAMES.RESCORE)[0]!;
    eq('rescore ran but discarded itself', rescoreJob.state, 'completed');
    assert('discard logged', rescoreJob.logs.some((l) => l.includes('terminal')));
    const row = [...prisma.tables.audit.rows.values()].find((r) => r['id'] === auditId)!;
    eq('status untouched by the discarded rescore', row['status'], 'CANCELED');
  }

  console.log('\n[14] PrismaGscCredentialsSource');
  {
    const prisma = freshPrisma();
    const source = new PrismaGscCredentialsSource(prisma, { clientId: 'cid', clientSecret: 'csecret', encryptionKey: KEY });
    eq('no Domain on record -> null', await source.resolve('https://nowhere.test'), null);
  }
  {
    const prisma = freshPrisma();
    prisma.tables.domain.create({ data: { id: 'dom_1', projectId: 'proj_1', hostname: 'connected.test' } });
    const source = new PrismaGscCredentialsSource(prisma, { clientId: 'cid', clientSecret: 'csecret', encryptionKey: KEY });
    eq('Domain exists but no GscIntegration -> null', await source.resolve('https://connected.test'), null);
  }
  {
    const prisma = freshPrisma();
    prisma.tables.domain.create({ data: { id: 'dom_1', projectId: 'proj_1', hostname: 'revoked.test' } });
    prisma.tables.gscIntegration.create({ data: { id: 'gsc_1', projectId: 'proj_1', siteUrl: 'https://revoked.test/', status: 'REVOKED' } });
    const source = new PrismaGscCredentialsSource(prisma, { clientId: 'cid', clientSecret: 'csecret', encryptionKey: KEY });
    eq('REVOKED integration -> null, not an error', await source.resolve('https://revoked.test'), null);
  }
  {
    const prisma = freshPrisma();
    prisma.tables.domain.create({ data: { id: 'dom_1', projectId: 'proj_1', hostname: 'valid.test' } });
    prisma.tables.gscIntegration.create({
      data: {
        id: 'gsc_1', projectId: 'proj_1', siteUrl: 'https://valid.test/', status: 'CONNECTED',
        accessTokenEnc: encryptToken('still-good-token', KEY),
        tokenExpiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    // Baseline AFTER the row is created (create() itself counts as a
    // statement) so the assertion below reflects work `resolve()` did, not
    // the test's own setup.
    const baselineStatements = prisma.tables.gscIntegration.stats.statements;
    const source = new PrismaGscCredentialsSource(prisma, { clientId: 'cid', clientSecret: 'csecret', encryptionKey: KEY });
    const resolved = await source.resolve('https://valid.test');
    eq('unexpired token decrypted and returned directly', resolved?.accessToken, 'still-good-token');
    eq('no refresh performed (no additional writes to the integration row)',
      prisma.tables.gscIntegration.stats.statements, baselineStatements);
  }
  {
    const prisma = freshPrisma();
    prisma.tables.domain.create({ data: { id: 'dom_1', projectId: 'proj_1', hostname: 'expired.test' } });
    prisma.tables.gscIntegration.create({
      data: {
        id: 'gsc_1', projectId: 'proj_1', siteUrl: 'https://expired.test/', status: 'CONNECTED',
        accessTokenEnc: encryptToken('stale-token', KEY),
        refreshTokenEnc: encryptToken('refresh-me', KEY),
        tokenExpiresAt: new Date(Date.now() - 1000),
      },
    });
    const { fetch } = fetchQueue([json(200, { access_token: 'fresh-token', expires_in: 3600 })]);
    const source = new PrismaGscCredentialsSource(prisma, { clientId: 'cid', clientSecret: 'csecret', encryptionKey: KEY, fetchImpl: fetch });
    const resolved = await source.resolve('https://expired.test');
    eq('expired token triggers a refresh', resolved?.accessToken, 'fresh-token');
    const row = prisma.tables.gscIntegration.rows.get('gsc_1')!;
    assert('new access token persisted encrypted', row['accessTokenEnc'] !== undefined && row['accessTokenEnc'] !== 'fresh-token');
    eq('new token decrypts correctly', decryptToken(row['accessTokenEnc'] as string, KEY), 'fresh-token');
    assert('expiry pushed into the future', (row['tokenExpiresAt'] as Date).getTime() > Date.now());
    eq('status confirmed CONNECTED', row['status'], 'CONNECTED');
  }
  {
    const prisma = freshPrisma();
    prisma.tables.domain.create({ data: { id: 'dom_1', projectId: 'proj_1', hostname: 'dead.test' } });
    prisma.tables.gscIntegration.create({
      data: {
        id: 'gsc_1', projectId: 'proj_1', siteUrl: 'https://dead.test/', status: 'CONNECTED',
        refreshTokenEnc: encryptToken('dead-refresh', KEY),
        tokenExpiresAt: new Date(Date.now() - 1000),
      },
    });
    const { fetch } = fetchQueue([text(400, JSON.stringify({ error: 'invalid_grant' }))]);
    const source = new PrismaGscCredentialsSource(prisma, { clientId: 'cid', clientSecret: 'csecret', encryptionKey: KEY, fetchImpl: fetch });
    let threw: unknown;
    try { await source.resolve('https://dead.test'); } catch (err) { threw = err; }
    assert('a revoked grant surfaces as AuthError', threw instanceof AuthError);
    eq('integration marked REVOKED for next time', prisma.tables.gscIntegration.rows.get('gsc_1')!['status'], 'REVOKED');
  }
  {
    // The bug found and fixed while designing this suite: an unexpired but
    // undecryptable token must fail closed, not propagate a bare
    // DecryptionError that the queue would misclassify as transient.
    const prisma = freshPrisma();
    prisma.tables.domain.create({ data: { id: 'dom_1', projectId: 'proj_1', hostname: 'corrupt.test' } });
    prisma.tables.gscIntegration.create({
      data: {
        id: 'gsc_1', projectId: 'proj_1', siteUrl: 'https://corrupt.test/', status: 'CONNECTED',
        accessTokenEnc: 'not-even-the-right-format',
        tokenExpiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const source = new PrismaGscCredentialsSource(prisma, { clientId: 'cid', clientSecret: 'csecret', encryptionKey: KEY });
    let threw: unknown;
    try { await source.resolve('https://corrupt.test'); } catch (err) { threw = err; }
    assert('a corrupt-but-unexpired token throws AuthError, not DecryptionError', threw instanceof AuthError);
    assert('AuthError is non-retryable, so this fails fast through the queue too', isNonRetryable(threw));
    eq('integration flagged for operator attention', prisma.tables.gscIntegration.rows.get('gsc_1')!['status'], 'ERROR');
  }

  console.log('\n[15] PrismaEnrichmentStore — savePerformance / saveSearchAnalytics');
  {
    const prisma = freshPrisma();
    const store = new PrismaEnrichmentStore(prisma);
    prisma.tables.audit.create({ data: { id: 'audit_1', projectId: 'proj_1', domainId: 'dom_1', pagesCrawled: 10 } });
    prisma.tables.auditPage.create({ data: { id: deterministicId('audit_page', 'audit_1', deterministicId('urlhash-stand-in')), auditId: 'audit_1', urlHash: 'x'.repeat(64), url: 'https://p.test/', path: '/' } });

    const written = await store.savePerformance('audit_1', [
      { url: 'https://p.test/', strategy: 'MOBILE', lighthouseScore: 55, lab: { lcpMs: 3000 }, field: { lcpMs: 3200 } },
    ]);
    eq('one sample written', written, 1);
    const again = await store.savePerformance('audit_1', [
      { url: 'https://p.test/', strategy: 'MOBILE', lighthouseScore: 55, lab: { lcpMs: 3000 }, field: { lcpMs: 3200 } },
    ]);
    eq('re-saving the identical sample is idempotent', again, 0);
    eq('exactly one row exists', prisma.tables.performanceMetrics.rows.size, 1);
  }
  {
    const prisma = freshPrisma();
    const store = new PrismaEnrichmentStore(prisma);
    prisma.tables.audit.create({ data: { id: 'audit_1', projectId: 'proj_1', domainId: 'dom_1' } });
    const written = await store.saveSearchAnalytics('audit_1', [{ page: 'https://p.test/a', clicks: 3, impressions: 30, position: 5 }]);
    eq('no connected GSC integration -> 0 written, not an error', written, 0);
  }
  {
    const prisma = freshPrisma();
    const store = new PrismaEnrichmentStore(prisma);
    prisma.tables.audit.create({ data: { id: 'audit_1', projectId: 'proj_1', domainId: 'dom_1' } });
    prisma.tables.gscIntegration.create({ data: { id: 'gsc_1', projectId: 'proj_1', siteUrl: 'https://p.test/' } });

    const written = await store.saveSearchAnalytics('audit_1', [
      { page: 'https://p.test/a', clicks: 4, impressions: 40, position: 6.5 },
    ]);
    eq('row written once an integration exists', written, 1);
    const row = [...prisma.tables.gscAnalytics.rows.values()][0]!;
    eq('ctr computed from clicks/impressions', row['ctr'], 0.1);
    eq('sentinel empty strings, not null, for query/country/device', row['query'], '');

    const again = await store.saveSearchAnalytics('audit_1', [
      { page: 'https://p.test/a', clicks: 4, impressions: 40, position: 6.5 },
    ]);
    eq('re-saving the same day/page is idempotent', again, 0);
  }

  console.log('\n[16] PrismaEnrichmentStore.rescore — the pure re-score itself');
  {
    const perfectChecks: CheckOutcome[] = ISSUE_TYPES.map((s) => ({
      key: s.key,
      category: CATEGORY_TO_SCORE_CATEGORY[s.category],
      severity: s.defaultSeverity,
      weight: s.weight,
      scope: s.scope,
      effort: s.effort,
      applicableUnits: s.scope === 'SITE' ? 1 : 40,
      failedUnits: 0,
    }));
    const initial = calculateUfuqScore({ checks: perfectChecks, performance: null, pagesCrawled: 40 });
    eq('sanity: an all-passing site with no performance data scores 100', initial.score, 100);
    // PERFORMANCE is Not Applicable only when BOTH metric data AND rule
    // checks are absent (see docs/SCORING.md §5). The catalog's own perf.*
    // rule checks (render-blocking, compression, ...) are present and passing
    // here, so the category is already applicable from rules alone — the
    // metric blend (75% metric / 25% rule, §4) only kicks in once PSI data
    // exists. Confirmed against the scoring package directly before writing
    // this assertion.
    eq('sanity: PERFORMANCE is applicable from rule checks alone', initial.categories.PERFORMANCE.applicable, true);
    eq('sanity: rule-only PERFORMANCE score is 100 when every perf.* check passes', initial.categories.PERFORMANCE.score, 100);

    const prisma = freshPrisma();
    const store = new PrismaEnrichmentStore(prisma);
    const fields = toAuditScoreFields(initial);
    prisma.tables.audit.create({
      data: {
        id: 'audit_1', projectId: 'proj_1', domainId: 'dom_1', pagesCrawled: 40,
        ...fields,
        scoreBreakdown: { ...(fields.scoreBreakdown as Record<string, unknown>), checks: perfectChecks },
      },
    });

    const noPerfData = await store.rescore('audit_1');
    eq('rescoring with zero PerformanceMetrics rows reproduces the provisional score exactly', noPerfData.score, 100);
    eq('PERFORMANCE was already applicable (rule-only) before any PSI data existed', noPerfData.performanceApplicable, true);

    await store.savePerformance('audit_1', [
      { url: `${server.origin}/`, strategy: 'MOBILE', lighthouseScore: 5, lab: { lcpMs: 15000, fcpMs: 8000, clsScore: 0.9, tbtMs: 3000, siMs: 15000, ttfbMs: 5000 }, field: { lcpMs: 16000, inpMs: 2000, cls: 0.9, ttfbMs: 5000 } },
    ]);

    const withPerfData = await store.rescore('audit_1');
    assert('a terrible PSI sample pulls the overall score down once it lands', withPerfData.score < 100, `${withPerfData.score}`);
    eq('PERFORMANCE still reports applicable, now metric-backed', withPerfData.performanceApplicable, true);
    // Assert on the category float, not the rounded overall score: precise
    // (100 -> 27.51 for this exact input, confirmed by direct calculation
    // before writing this assertion) and independent of how the other five
    // categories' weights happen to round the headline number.
    const updatedPerfScore = (prisma.tables.audit.rows.get('audit_1')!['performanceScore'] as number) ?? 0;
    assert(
      'the PERFORMANCE category score itself dropped substantially, not just rounding noise',
      updatedPerfScore <= 40,
      `${updatedPerfScore}`,
    );

    const updatedRow = prisma.tables.audit.rows.get('audit_1')!;
    eq('the Audit row itself was updated in place', updatedRow['ufuqScore'], withPerfData.score);
    assert('checks remain in scoreBreakdown for a possible future rescore',
      Array.isArray((updatedRow['scoreBreakdown'] as { checks?: unknown[] })?.checks));
  }
  {
    const prisma = freshPrisma();
    const store = new PrismaEnrichmentStore(prisma);
    prisma.tables.audit.create({ data: { id: 'audit_no_checks', projectId: 'proj_1', domainId: 'dom_1' } });
    let threw: unknown;
    try { await store.rescore('audit_no_checks'); } catch (err) { threw = err; }
    assert('an audit with no persisted CheckOutcome[] fails loudly rather than guessing', threw instanceof Error);
  }
  {
    const prisma = freshPrisma();
    const store = new PrismaEnrichmentStore(prisma);
    let threw: unknown;
    try { await store.rescore('does-not-exist'); } catch (err) { threw = err; }
    assert('rescoring a nonexistent audit throws rather than silently no-oping', threw instanceof Error);
  }
} finally {
  await server.close();
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
