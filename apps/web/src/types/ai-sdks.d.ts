/**
 * `@anthropic-ai/sdk` and `openai` are optional runtime dependencies — see
 * lib/ai-fix.ts. Neither is installed in apps/web; a dynamic `import()`
 * wrapped in try/catch handles the runtime MODULE_NOT_FOUND, but TypeScript
 * still resolves module specifiers statically at compile time regardless of
 * that try/catch. These shims tell it to trust the specifiers and type them
 * as `any`, same fix as types/bullmq.d.ts.
 */
declare module '@anthropic-ai/sdk';
declare module 'openai';
