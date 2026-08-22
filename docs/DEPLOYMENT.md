# Phase 4 — Production Verification, Migration & Deployment Readiness

## 1. What this phase actually found

Phase 4's brief was to review the codebase for missing wiring, unhandled
edge cases, and orphan imports before writing deployment instructions. Rather
than a paper review, everything below was found by actually trying to
typecheck the full workspace end to end (`tsc --noEmit` per package, plus a
full run of `npm run verify` afterward to confirm no regressions) — something
that had never been done in one pass across all packages before, because the
verification convention this project has used since Phase 1 is
`node --experimental-strip-types some.verify.ts`, which **strips types and
runs the JavaScript — it never typechecks.** That convention exists for a real
reason (no npm install budget for `turbo`/`vitest`/`tsc` at the workspace
root), but it also means a real class of bug — two files disagreeing about a
shared type, an import that only resolves by accident — could exist
undetected through eight "all green" milestones. Two did.

### Finding 1 (fixed): the worker had no real entrypoint

`apps/worker/src/index.ts` — the file `package.json`'s `main`, `dev`, and
`start` all pointed at — is a pure barrel re-export with no top-level side
effects:

```ts
export * from './queues/topology.ts';
export * from './bootstrap.ts';
// ...
```

Running it starts a Node process that imports some modules and exits. Every
processor, the state machine, the BullMQ adapter, and the real PSI/GSC
providers were fully built and unit-tested in isolation across M6–M8 — but
nothing ever constructed them together, connected to a real Redis/Postgres,
and called `bootstrapWorker()`. Grepping for the concrete classes
(`PrismaAuditPersistence`, `PrismaEnrichmentStore`, `PrismaGscCredentialsSource`)
confirmed it: every reference was inside a `*.verify.ts` test file, never in
an app entrypoint.

**Fix:** [`apps/worker/src/main.ts`](../apps/worker/src/main.ts) — reads
`DATABASE_URL`/`REDIS_URL` (fails fast if either is missing), constructs a
shared `ioredis` connection, wires `BullMqQueueRuntime` with real
`Queue`/`Worker`/`UnrecoverableError` factories, constructs the real Prisma-
backed persistence/enrichment-store/cancellation-registry, wires PSI and GSC
providers only when their credentials are present, and calls
`bootstrapWorker()` + `installShutdownHandlers()`. Both the package-level and
root `worker:dev`/`start` scripts now point at it. This is written correctly
against the same dependency shapes M6–M8 already test against fakes, and
`bullmq`/`ioredis` were installed and the whole workspace typechecks clean
against it — but, like `bullmq-runtime.ts`'s own header comment already
admitted before this phase, **it has not been run against a live Redis or
Postgres in this environment.** The first real run against live infra is the
remaining unverified step.

### Finding 2 (fixed): `@ufuq/database`'s public entry point didn't export its own repositories

`packages/database/src/index.ts` exported the Prisma singleton and re-exported
`@prisma/client`, but not `PrismaAuditPersistence`, `PrismaEnrichmentStore`, or
`PrismaGscCredentialsSource` — the three classes that implement the engine's
and worker's persistence ports. Every consumer, including the M5/M6/M8 test
suites, reached them through a deep relative path
(`../../../database/src/repositories/audit-persistence.ts`) instead of the
package's own public surface. Fixed by re-exporting all three from `index.ts`.
`apps/worker/src/main.ts` still imports them by relative path, matching the
convention every other worker file already uses for cross-package imports in
this npm-only, non-workspace-linked setup — but they're no longer
*unreachable* any other way.

### Finding 3 (fixed): three real type errors, invisible until this phase's full typecheck

- **`packages/database/src/prisma-port.ts`** declares `Delegate.createMany`
  against a loose `Record<string, unknown>`, on purpose, so the persistence
  layer can be contract-tested against a plain fake with no generated Prisma
  types. The real `PrismaClient`'s `createMany` is typed against its specific,
  narrower per-model input — so the concrete client structurally fails to
  satisfy the deliberately loose port. Every method the port needs exists and
  behaves correctly on the real client; only the generic parameter is
  stricter. Fixed with one documented cast at the construction site in
  `main.ts` (the port's own doc comment already called this the intended
  contract: "the real `PrismaClient` satisfies it structurally"). Tightening
  `PrismaLike` to be fully type-safe per model is a real, separate
  improvement, not done here.
- **`packages/engine/src/extractors/content.ts`** — a `let` variable typed
  `Cheerio<Element>` from its initializer (`$clone('body')`, a literal
  selector cheerio's types narrow specially) was later reassigned a
  `Cheerio<AnyNode>` value (from a dynamic selector string, which cheerio
  can't narrow). Fixed by explicitly typing the variable as `Cheerio<AnyNode>`
  and importing `AnyNode` from `domhandler` (cheerio's own types re-export
  from `domhandler` internally but don't expose it publicly) — added as an
  explicit dependency of `packages/engine` rather than relying on it being
  hoisted incidentally.
- **`packages/engine/src/pipeline/context.ts`** used the DOM-lib type
  `RequestRedirect` in a package whose `tsconfig.json` only includes lib
  `ES2022`. Fixed by spelling the three-value union out as a literal type
  instead of pulling in the DOM lib for one type name.
- **`packages/engine/test/m3.verify.ts`** had one `boolean | undefined` passed
  where a test helper expected `boolean`, under `noUncheckedIndexedAccess`.
  Cosmetic (the runtime behavior was already correct — `undefined` is falsy)
  but fixed with `?? false` for a clean typecheck.

All four fixes were verified two ways: `tsc --noEmit` clean across
`apps/web`, `apps/worker`, `packages/engine`, and `packages/integrations`, and
a full `npm run verify` re-run afterward (**ALL CHECKS PASSED**, same
1000+-assertion count as before) — the fixes are compile-time-only or
behavior-preserving, not new logic.

### Known, not fixed: `packages/database` has no `tsconfig.json` or typecheck script

Every other package in the workspace has both. `packages/database`'s own
correctness has still been exercised heavily — the M5 suite runs its
repositories against a hand-written fake Prisma client
(`packages/database/test/fake-prisma.ts`) — but nothing runs `tsc` over it in
isolation the way `apps/worker typecheck` now effectively does for it
transitively (via the relative imports in `main.ts`). Left as a follow-up
rather than fixed blind, since choosing the right `lib`/`strict` flags to
match its actual usage deserves its own pass, not a copy-paste of another
package's config.

## 2. Package & service inventory

| Package | Role | Depends on |
|---|---|---|
| `apps/web` | Next.js 15 dashboard, lead-gen widget, white-label reports, project settings, `/api/health` | `@ufuq/scoring`, `@ufuq/database`, `@ufuq/catalog` (source imports); optionally `bullmq`, `ioredis`, `@anthropic-ai/sdk`/`openai` at runtime |
| `apps/worker` | BullMQ processors: crawl → extract → score → enrich (PSI/GSC) → rescore | `bullmq`, `ioredis`, `@ufuq/database`, `@ufuq/engine`, `@ufuq/integrations` |
| `packages/scoring` | Pure scoring engine — categories, priority plan, grade bands. Zero runtime deps. | none |
| `packages/engine` | Crawler, extractors, rule engine (80 checks), Playwright escalation tier | `cheerio`, `domhandler`, `undici`/`parse5` (via cheerio) |
| `packages/database` | Prisma schema (33 models), repositories (persistence ports), crypto, deterministic IDs | `@prisma/client`, Postgres |
| `packages/integrations` | Real PSI (PageSpeed Insights) and GSC (Search Console) API clients + providers | none beyond `fetch` |
| `@ufuq/catalog` | The 80-check seed catalog — actually `packages/database/prisma/seed/issue-types/*`, aliased as a package via each consumer's tsconfig `paths`, not a real npm package | none |

Two deployable processes: `apps/web` (stateless, horizontally scalable) and
`apps/worker` (long-running, one or more instances, owns all crawling —
deliberately kept out of the Next.js process so a heavy crawl can't starve web
traffic; see `docs/STRUCTURE.md`).

## 3. Environment variables

`.env.example` at the repo root is authoritative for what to *set*. Checking
it against an actual `grep -r process.env` across `apps/` and `packages/*/src`
found the reverse is not quite true: every variable application code reads is
declared there, but several declared variables aren't read by any code yet —
`S3_*`, `NEXTAUTH_*`, `AI_PROVIDER`, `BILLING_PROVIDER`, `CRAWLER_USER_AGENT`,
`CRAWLER_MAX_CONCURRENCY`, `PLAYWRIGHT_ENABLED`, `APP_URL`. That's not drift;
it's `.env.example` documenting config surface for schema/features that exist
(`Subscription`, `Plan`, object-storage columns on `WhiteLabelReport`) but
aren't wired to code yet — auth, billing, S3 upload, and crawler-level env
tuning (crawl settings are currently read from `Project.crawlConfig` JSON per
project, not process env) are all future work, not this phase's scope.

Required for `apps/worker` to do anything: `DATABASE_URL`, `REDIS_URL`.
Required for `apps/web` to serve real (non-mock) data: `DATABASE_URL`.
Everything else gates one optional feature each — `GET /api/health` reports
exactly which of the *currently wired* ones are present.

## 4. Cloud deployment

**`apps/web` → Vercel.** It's a standard Next.js 15 App Router app with no
Vercel-incompatible APIs (no `fs` access outside build, no long-lived
in-memory state that must survive across requests). Set `DATABASE_URL`,
`REDIS_URL`, and whichever optional keys apply as Vercel project environment
variables. `apps/web`'s own `next.config.mjs` already `transpilePackages`s the
source-imported workspace packages, so no separate build step for them is
needed.

**`apps/worker` → Railway / Render / a small AWS ECS task.** Not Vercel — it's
a long-running process with Playwright's browser binary as a real dependency
(memory- and disk-heavier than a serverless function comfortably allows), and
BullMQ's `Worker` needs a persistent process to hold its Redis connection
open, not a request-scoped one. Any platform that runs `npm start` in a
container with the same env vars works; `docker-compose.yml`'s Postgres/Redis
images are for local dev only — use managed Postgres (Railway/RDS/Supabase)
and managed Redis (Railway/Upstash/ElastiCache) in production, both reachable
from wherever the worker runs.

**Migration on deploy:** run `npx prisma migrate deploy` (not `migrate dev`)
against production `DATABASE_URL` as a release step, then `npm run db:seed`
once — the seed script is the 80-check catalog, not per-tenant data, so it's
idempotent-by-design to re-run but only needs to run once per schema version.

**Health check:** point the platform's health probe (Railway healthcheck,
ECS target group, an uptime monitor) at `GET /api/health` on the `apps/web`
deployment. It returns `503` when Postgres is unreachable or unconfigured —
the one dependency nothing in this app can meaningfully degrade around — and
`200` with `"status":"degraded"` when only Redis is unreachable, matching the
sanctioned degraded mode already built into `lib/trigger-audit.ts` (queueing
disabled, dashboard still serves labeled sample data).

## 5. What "done" means here, honestly

Everything in this list has real, typechecked, unit-or-integration-tested code
behind it. What it has *not* had, in this environment, is a run against live
Postgres, live Redis, or a real Playwright browser — because none exist here.
That gap is the same one called out at every milestone in this project
(bullmq-runtime.ts's own comment, the AI SDK dynamic imports, GSC/PSI's
`fetch`-based clients) and is not new to this phase; this phase's job was to
find and close every gap that *wasn't* that one — the ones that were just
missing wiring or a bad type, not missing infrastructure — and it did.
