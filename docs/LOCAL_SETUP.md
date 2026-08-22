# Local Run & Migration Guide

Everything below has been run and verified in this repository except where marked
**(unverified)** — this environment has no Docker, no live Postgres/Redis, and
`npm install` OOMs on a full workspace install, so those specific steps are
written correctly against the actual code but have not been executed end to end.
Where that matters, the honest state is called out rather than glossed over.

## 0. Prerequisites

- Node.js ≥ 20.11 (this repo was built and verified against Node 24)
- Docker, for Postgres/Redis via `docker-compose.yml` — or point `DATABASE_URL`/
  `REDIS_URL` at already-running instances instead
- **npm, not pnpm**, despite `packageManager: pnpm@9.15.0` in the root
  `package.json` and the `pnpm-workspace.yaml` file. Neither pnpm nor turbo is
  actually installed in this environment. Install **per package**, not at the
  workspace root — a full root `npm install` has OOM'd here twice
  (`packages/database` and the repo root itself). Scoped installs
  (`cd apps/web && npm install`) succeed reliably.

## 1. Start Postgres + Redis

```bash
docker compose up -d
```

This starts `postgres:16-alpine` on `5432` and `redis:7-alpine` on `6379` (see
`docker-compose.yml`), both with healthchecks. An optional `minio` service (S3-
compatible storage, for HTML snapshots / PDF reports) starts only with
`docker compose --profile storage up -d` — nothing currently in the app writes
to it yet, so skip it unless you're working on that.

```bash
docker compose down       # stop, keep data
docker compose down -v    # stop, wipe volumes
```

**(unverified)** — written against the compose file's actual healthchecks and
credentials (`ufuq`/`ufuq`/`ufuq`), not run in this session.

## 2. Configure environment

```bash
cp .env.example .env
```

Fill in at minimum for local dev:
- `DATABASE_URL` / `DIRECT_DATABASE_URL` — already correct for the compose
  Postgres above if you didn't change its credentials
- `REDIS_URL` — already correct for the compose Redis above
- `ENCRYPTION_KEY` — a 32-byte hex string, e.g. `openssl rand -hex 32` — needed
  before any GSC OAuth token can be encrypted/decrypted (see
  `packages/database/src/crypto.ts`)

Everything else (`ANTHROPIC_API_KEY`, `PAGESPEED_API_KEY`, `STRIPE_SECRET_KEY`,
Google OAuth) is optional for local dev — every code path that needs one
degrades honestly and visibly when it's absent (a labeled "Sample data" banner,
a template-based AI fix instead of a real one, a skipped enrichment provider)
rather than crashing or silently faking success. `GET /api/health` reports
exactly which of these are configured.

## 3. Install dependencies (per package, not at the root)

```bash
cd apps/web && npm install --no-audit --no-fund --maxsockets 3 && cd ../..
cd apps/worker && npm install --no-audit --no-fund --maxsockets 3 && cd ../..
cd packages/database && npm install --no-audit --no-fund --maxsockets 3 && cd ../..
```

Repeat for any other package you're actively changing
(`packages/engine`, `packages/integrations`, `packages/scoring`). `packages/database`
needs `DATABASE_URL`/`DIRECT_DATABASE_URL` exported in the shell for
`prisma validate`/`prisma generate` to run as part of its install/postinstall.

## 4. Run the database migration

```bash
cd packages/database
npx prisma migrate dev --name init
```

This applies `packages/database/prisma/schema.prisma` (33 models — see
`docs/STRUCTURE.md` for the original plan; the schema itself is the source of
truth) against the Postgres started in step 1. **(unverified)** — the schema
has been validated structurally (`prisma validate`) and diffed against a
dependency-free structural linter in this session, but never applied to a real
migration history, since no live Postgres exists here.

## 5. Seed the issue catalog

```bash
npm run db:seed
```

Runs `packages/database/prisma/seed/index.ts`, loading the 80-check catalog
(`packages/database/prisma/seed/issue-types/*.ts`, exported as `@ufuq/catalog`)
into the `issue_types` table. This is required before the worker can process a
real audit — `bootstrapWorker()` in `apps/worker/src/bootstrap.ts` refuses to
start at all if the seeded catalog doesn't match the rule engine's own
registry (`assertRegistryMatchesCatalog`), rather than silently scoring against
a stale or incomplete set of checks.

## 6. Run the app

Two independent processes, from the repo root:

```bash
npm run dev          # apps/web — Next.js on :3000
npm run worker:dev    # apps/worker — BullMQ worker process
```

`apps/web` alone is fully useful without the worker or a database at all: every
page falls back to honest mock/sample data (see any "Sample data" banner) when
`DATABASE_URL`/`REDIS_URL` aren't reachable. The worker is what turns "type a
URL and get a sample dashboard" into "type a URL and get a real crawl."

**Until this session, `npm run worker:dev` did not actually do anything** —
it pointed at `apps/worker/src/index.ts`, a pure barrel re-export with no
top-level side effects, so the process started and exited immediately without
registering a single job handler. `apps/worker/src/main.ts` is the real
entrypoint now (see `docs/DEPLOYMENT.md` for what it wires up), and both the
per-package and root `worker:dev`/`start` scripts point at it.

## 7. Verify everything is wired correctly

```bash
curl http://localhost:3000/api/health
```

Returns `503` with `"status":"down"` if Postgres isn't reachable (or isn't
configured — see `docs/DEPLOYMENT.md` for why that counts as "down" rather than
"degraded"), `200` with `"degraded"` if Redis isn't reachable, `200` with
`"ok"` if both are. Also reports which optional API keys
(`PAGESPEED_API_KEY`, `ANTHROPIC_API_KEY`/`OPENAI_API_KEY`, the Google OAuth +
`ENCRYPTION_KEY` trio, `STRIPE_SECRET_KEY`) are present — presence only, not
that they're valid; validating them live would mean spending real API quota on
every health check.

```bash
npm run verify
```

Runs the full dependency-free assertion suite across every package (M1–M8,
1000+ assertions) via `node --experimental-strip-types` — no live Postgres,
Redis, or Docker required. This is what has actually been run and re-run
throughout this project; it is the thing to trust over any claim about runtime
behavior that hasn't also been through `npm run typecheck` (see the note in
`docs/DEPLOYMENT.md` about what that surfaced that `verify` alone did not).
