/**
 * `bullmq` and `ioredis` are optional runtime dependencies here — apps/web
 * can enqueue a real audit job (lib/trigger-audit.ts) and ping Redis for
 * /api/health (lib/health.ts) when they're installed and `REDIS_URL` is set,
 * but neither is a hard dependency of this app the way both are of
 * @ufuq/worker. Without this shim, TypeScript fails to resolve the modules'
 * types at compile time even though every import site is wrapped in
 * try/catch — a try/catch only guards the runtime path, not `tsc`'s static
 * module resolution. This tells TypeScript to trust the specifiers and type
 * them as `any`, matching how an optional peer dependency is normally
 * declared.
 */
declare module 'bullmq';
declare module 'ioredis';
