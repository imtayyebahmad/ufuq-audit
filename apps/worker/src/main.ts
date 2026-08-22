import { Queue, Worker, UnrecoverableError } from 'bullmq';
import IORedis from 'ioredis';
import { prisma } from '../../../packages/database/src/index.ts';
import type { PrismaLike } from '../../../packages/database/src/prisma-port.ts';
import { PrismaAuditPersistence } from '../../../packages/database/src/repositories/audit-persistence.ts';
import { PrismaEnrichmentStore } from '../../../packages/database/src/repositories/enrichment-store.ts';
import { PrismaGscCredentialsSource } from '../../../packages/database/src/repositories/gsc-credentials-source.ts';
import { ISSUE_TYPES, scoreCategoryOf } from '../../../packages/database/prisma/seed/issue-types/index.ts';
import { PageSpeedInsightsProvider } from '../../../packages/integrations/src/psi/provider.ts';
import { SearchConsoleProvider } from '../../../packages/integrations/src/gsc/provider.ts';
import { RedisCancellationRegistry } from './lib/cancellation.ts';
import { BullMqQueueRuntime, type BullMqFactories } from './queues/bullmq-runtime.ts';
import { bootstrapWorker, installShutdownHandlers } from './bootstrap.ts';

/**
 * The actual production entrypoint — `npm run start` / `npm run dev` in this
 * package point here.
 *
 * Before this file existed, `src/index.ts` (a pure barrel re-export with no
 * top-level side effects) was the configured entrypoint: running it started
 * a Node process that imported some type definitions and exited immediately,
 * without ever connecting to Redis or Postgres or registering a single job
 * handler. Every processor, the state machine, and the BullMQ adapter were
 * fully built and unit-tested in isolation (M6–M8) but never wired together
 * for a real run — this file is that wiring.
 *
 * Like `bullmq-runtime.ts` itself, this has not been executed against a live
 * Redis/Postgres in this environment. It is written directly against the
 * BullMQ 5 and ioredis APIs, type-checked, and follows the same dependency
 * shapes the M6–M8 test suites already exercise against the in-memory/fake
 * adapters — but the live-infra path is unverified until it runs against the
 * real services once (see docs/DEPLOYMENT.md).
 */

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`[worker] Missing required environment variable: ${name}`);
    process.exit(1);
  }
  return value;
}

async function main() {
  const databaseUrl = requireEnv('DATABASE_URL');
  const redisUrl = requireEnv('REDIS_URL');
  void databaseUrl; // consumed by Prisma via its own env lookup at construction time

  // BullMQ's blocking commands need this disabled on the shared connection —
  // the standard, well-documented gotcha when handing ioredis to BullMQ.
  const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });

  const factories: BullMqFactories = {
    createQueue: (name, conn) => new Queue(name, { connection: conn as never }),
    createWorker: (name, processor, options, conn) =>
      new Worker(name, processor as never, { ...options, connection: conn as never }) as never,
    createUnrecoverableError: (message) => new UnrecoverableError(message),
  };

  const runtime = new BullMqQueueRuntime({
    connection,
    factories,
    onJobFailed: (queue, jobId, error) => {
      console.error(`[worker] job failed in ${queue} (${jobId ?? 'unknown'}):`, error.message);
    },
  });

  // `PrismaLike` (packages/database/src/prisma-port.ts) declares each
  // delegate's `createMany` as taking `Record<string, unknown>` so the
  // persistence layer can be contract-tested against a plain fake with no
  // generated types. The real `PrismaClient`'s `createMany` is typed against
  // its specific per-model input type, which is *narrower* than
  // `Record<string, unknown>` — so structurally the concrete client fails to
  // satisfy the deliberately-loose port, even though every method it needs
  // exists and behaves correctly at runtime. This cast is the sanctioned
  // escape hatch the port's own doc comment describes ("the real PrismaClient
  // satisfies it structurally"); tightening the port to be fully type-safe
  // per-model is a real improvement but a separate, larger change.
  const db = prisma as unknown as PrismaLike;
  const persistence = new PrismaAuditPersistence(db);
  const store = new PrismaEnrichmentStore(db);
  const cancellation = new RedisCancellationRegistry(connection);

  const pagespeedKey = process.env.PAGESPEED_API_KEY;
  const performance = pagespeedKey ? new PageSpeedInsightsProvider({ apiKey: pagespeedKey }) : undefined;
  if (!pagespeedKey) console.log('[worker] PAGESPEED_API_KEY not set — performance enrichment disabled.');

  const googleClientId = process.env.GOOGLE_CLIENT_ID;
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const encryptionKey = process.env.ENCRYPTION_KEY;
  const searchAnalytics =
    googleClientId && googleClientSecret && encryptionKey
      ? new SearchConsoleProvider({
          credentials: new PrismaGscCredentialsSource(db, {
            clientId: googleClientId,
            clientSecret: googleClientSecret,
            encryptionKey,
          }),
        })
      : undefined;
  if (!searchAnalytics) console.log('[worker] Google OAuth / ENCRYPTION_KEY not fully set — Search Console enrichment disabled.');

  const catalog = ISSUE_TYPES.map((seed) => ({ ...seed, scoreCategory: scoreCategoryOf(seed), isActive: true }));

  const TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELED']);
  const isTerminal = async (auditId: string): Promise<boolean> => {
    const audit = await prisma.audit.findUnique({ where: { id: auditId }, select: { status: true } });
    return !audit || TERMINAL_STATUSES.has(audit.status);
  };

  const handle = bootstrapWorker({
    runtime,
    persistence,
    catalog,
    cancellation,
    enrichment: { enabled: true, store, performance, searchAnalytics },
    isTerminal,
  });

  runtime.start();
  installShutdownHandlers(handle);

  console.log('[worker] ready — listening for audit.run, enrich.psi, enrich.gsc, audit.rescore');
}

main().catch((err) => {
  console.error('[worker] fatal startup error:', err);
  process.exit(1);
});
