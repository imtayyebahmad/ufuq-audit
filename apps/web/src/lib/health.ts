import { getPrisma, isDatabaseConfigured } from './db';

export type CheckStatus = 'ok' | 'error' | 'not_configured';

export interface HealthCheck {
  status: CheckStatus;
  detail: string;
  latencyMs?: number;
}

export interface ApiKeyStatus {
  configured: boolean;
  /** True only when every credential that group needs is present, not that it's been verified live. */
  vars: string[];
}

export interface HealthReport {
  status: 'ok' | 'degraded' | 'down';
  timestamp: string;
  checks: {
    postgres: HealthCheck;
    redis: HealthCheck;
  };
  apiKeys: Record<'pagespeed' | 'anthropic' | 'openai' | 'googleSearchConsole' | 'stripe', ApiKeyStatus>;
}

const CHECK_TIMEOUT_MS = 5000;

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

async function checkPostgres(): Promise<HealthCheck> {
  if (!isDatabaseConfigured()) {
    return { status: 'not_configured', detail: 'DATABASE_URL is not set.' };
  }
  const start = Date.now();
  try {
    const prisma = await getPrisma();
    if (!prisma) return { status: 'error', detail: 'Prisma client failed to load.' };
    await withTimeout(prisma.$queryRaw`SELECT 1`, CHECK_TIMEOUT_MS, 'Postgres query');
    return { status: 'ok', detail: 'Connected.', latencyMs: Date.now() - start };
  } catch (err) {
    return { status: 'error', detail: err instanceof Error ? err.message : 'Unknown error', latencyMs: Date.now() - start };
  }
}

async function checkRedis(): Promise<HealthCheck> {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    return { status: 'not_configured', detail: 'REDIS_URL is not set.' };
  }
  const start = Date.now();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- ioredis is an ambient `any` shim, see types/bullmq.d.ts
  let client: any;
  try {
    const mod = await import(/* webpackIgnore: true */ 'ioredis');
    const IORedis = mod.default ?? mod;
    client = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: CHECK_TIMEOUT_MS });
    await withTimeout(client.connect(), CHECK_TIMEOUT_MS, 'Redis connect');
    await withTimeout(client.ping(), CHECK_TIMEOUT_MS, 'Redis ping');
    return { status: 'ok', detail: 'Connected.', latencyMs: Date.now() - start };
  } catch (err) {
    return { status: 'error', detail: err instanceof Error ? err.message : 'Unknown error (is ioredis installed?)', latencyMs: Date.now() - start };
  } finally {
    if (client) client.quit().catch(() => {});
  }
}

function keyStatus(...names: string[]): ApiKeyStatus {
  return { configured: names.every((n) => Boolean(process.env[n])), vars: names };
}

/**
 * Everything checked here is presence-of-credential, not "this key actually
 * works" — verifying that would mean spending PSI/GSC/Stripe/LLM quota on
 * every health check, which is its own kind of outage. `postgres`/`redis`
 * are different: a real connection attempt is cheap and is the only way
 * "configured" and "reachable" aren't quietly different things.
 */
export async function getHealthReport(): Promise<HealthReport> {
  const [postgres, redis] = await Promise.all([checkPostgres(), checkRedis()]);

  const apiKeys: HealthReport['apiKeys'] = {
    pagespeed: keyStatus('PAGESPEED_API_KEY'),
    anthropic: keyStatus('ANTHROPIC_API_KEY'),
    openai: keyStatus('OPENAI_API_KEY'),
    googleSearchConsole: keyStatus('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ENCRYPTION_KEY'),
    stripe: keyStatus('STRIPE_SECRET_KEY'),
  };

  // Postgres is load-bearing for everything real this app does, so treat
  // "not configured" the same as "unreachable" for overall status — unlike
  // Redis, where lib/trigger-audit.ts already has a sanctioned degraded mode
  // (queueing disabled, dashboard still serves mock data) that isn't a fault.
  const status: HealthReport['status'] =
    postgres.status !== 'ok' ? 'down' : redis.status === 'error' ? 'degraded' : 'ok';

  return { status, timestamp: new Date().toISOString(), checks: { postgres, redis }, apiKeys };
}
