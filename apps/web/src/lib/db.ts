import type { PrismaClient } from '@ufuq/database';

/**
 * Guarded, lazy access to the real Prisma client.
 *
 * `@ufuq/database`'s singleton constructs `new PrismaClient()` at module top
 * level, and Prisma throws synchronously in that constructor if `DATABASE_URL`
 * is not set at all — so importing the module eagerly would crash every page
 * in this dev environment, where no Postgres is running.
 *
 * Checking `process.env.DATABASE_URL` before ever importing the module is
 * what makes this safe: the dynamic `import()` is never even attempted when
 * unconfigured, so there is nothing to catch a construction-time throw from.
 * A connection failure *after* construction (wrong host, DB not migrated) is
 * still possible and is the caller's responsibility to catch around the
 * actual query — see audit-data.ts.
 */

let cached: Promise<PrismaClient | null> | null = null;

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

export async function getPrisma(): Promise<PrismaClient | null> {
  if (!isDatabaseConfigured()) return null;

  if (!cached) {
    cached = import('@ufuq/database')
      .then((mod) => mod.prisma)
      .catch((err) => {
        console.error('[db] Failed to load @ufuq/database:', err instanceof Error ? err.message : err);
        return null;
      });
  }
  return cached;
}
