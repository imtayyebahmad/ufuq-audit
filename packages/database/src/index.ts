import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

// Repository implementations of the engine/worker ports. These were only
// reachable via deep relative imports (../../../database/src/repositories/...)
// until now — every consumer outside this package had to reach past its
// public entry point, which is the definition of an orphaned export.
export * from './repositories/audit-persistence.ts';
export * from './repositories/enrichment-store.ts';
export * from './repositories/gsc-credentials-source.ts';

/**
 * Single PrismaClient per process.
 *
 * Next.js dev-mode hot reload re-evaluates modules on every edit; without the
 * global cache each reload opens a new pool and exhausts Postgres connections
 * within a few minutes.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
