# UfuqAudit — Folder Structure

pnpm workspace + Turborepo. Two deployable apps, six shared packages.

The split exists for one operational reason: **the crawler must not run inside
the Next.js process.** Crawling is long-running, memory-hungry (Playwright), and
must scale independently of web traffic. `apps/web` enqueues; `apps/worker`
executes. Everything they share lives in `packages/*` as plain TypeScript source
consumed through the workspace — no build step between packages during dev.

```
ufuq-audit/
├── package.json                 # workspace root, turbo scripts
├── pnpm-workspace.yaml
├── turbo.json                   # task graph + globalEnv allowlist
├── .env.example
│
├── apps/
│   ├── web/                                    # Next.js 14 App Router
│   │   ├── src/
│   │   │   ├── app/
│   │   │   │   ├── (marketing)/                # public site
│   │   │   │   │   ├── page.tsx                #   landing + free audit widget
│   │   │   │   │   ├── pricing/
│   │   │   │   │   └── r/[shareToken]/         #   public shared report
│   │   │   │   ├── (auth)/                     # login / register / verify
│   │   │   │   ├── (dashboard)/                # authenticated app shell
│   │   │   │   │   ├── layout.tsx              #   sidebar + org switcher
│   │   │   │   │   ├── projects/
│   │   │   │   │   │   └── [projectId]/
│   │   │   │   │   │       ├── page.tsx        #     project overview + trend
│   │   │   │   │   │       └── audits/[auditId]/
│   │   │   │   │   │           ├── page.tsx    #       Ufuq Score + categories
│   │   │   │   │   │           ├── issues/     #       Fix This First plan
│   │   │   │   │   │           ├── pages/      #       crawled URL explorer
│   │   │   │   │   │           ├── aeo/        #       AEO dashboard
│   │   │   │   │   │           ├── geo/        #       AI visibility dashboard
│   │   │   │   │   │           └── performance/
│   │   │   │   │   ├── settings/               #   org, team, branding, billing
│   │   │   │   │   └── integrations/           #   GSC OAuth connect
│   │   │   │   └── api/
│   │   │   │       ├── auth/[...nextauth]/
│   │   │   │       ├── audits/                 #   POST enqueue, GET status (SSE)
│   │   │   │       ├── widget/                 #   public quick-audit endpoint
│   │   │   │       ├── webhooks/stripe/
│   │   │   │       └── integrations/gsc/callback/
│   │   │   ├── components/
│   │   │   │   ├── ui/                         # shadcn/ui primitives
│   │   │   │   ├── charts/                     # Recharts wrappers, score gauge
│   │   │   │   └── audit/                      # ScoreCard, IssueRow, FixPanel
│   │   │   ├── lib/                            # auth, rbac, api client, utils
│   │   │   ├── hooks/                          # React Query hooks
│   │   │   └── stores/                         # Zustand (filters, UI state)
│   │   └── public/
│   │
│   └── worker/                                 # BullMQ worker process
│       └── src/
│           ├── index.ts                        # bootstrap, graceful shutdown
│           ├── queues/                         # queue + scheduler definitions
│           │   ├── audit.queue.ts
│           │   ├── crawl.queue.ts
│           │   ├── ai.queue.ts
│           │   └── report.queue.ts
│           ├── processors/                     # one file per job type
│           │   ├── audit.processor.ts          #   orchestrates the pipeline
│           │   ├── crawl-url.processor.ts      #   fetch + extract one URL
│           │   ├── psi.processor.ts            #   PageSpeed Insights
│           │   ├── ai-fix.processor.ts         #   AI recommendations
│           │   └── report.processor.ts         #   PDF generation
│           └── lib/                            # redis, concurrency, telemetry
│
└── packages/
    ├── database/                               # @ufuq/database
    │   ├── prisma/
    │   │   ├── schema.prisma                   # ← the single source of truth
    │   │   ├── migrations/
    │   │   └── seed/
    │   │       ├── index.ts                    # idempotent upsert runner
    │   │       ├── verify.ts                   # catalog x @ufuq/scoring checks
    │   │       ├── docs.ts                     # regenerates docs/CHECKS.md
    │   │       ├── plans.seed.ts               # Free / Starter / Pro / Agency
    │   │       └── issue-types/                # the 80 MVP checks (-> 216+)
    │   │           ├── types.ts                #   IssueTypeSeed, engine->bucket map
    │   │           ├── technical.ts    (16)
    │   │           ├── content.ts      (15)
    │   │           ├── links.ts        ( 6)
    │   │           ├── schema.ts       ( 7)
    │   │           ├── performance.ts  ( 6)
    │   │           ├── aeo.ts          (10)
    │   │           ├── geo.ts          (12)
    │   │           └── security.ts     ( 8)
    │   └── src/index.ts                        # PrismaClient singleton + re-exports
    │
    ├── engine/                                 # @ufuq/engine — the audit brain
    │   └── src/
    │       ├── crawler/
    │       │   ├── fetcher.ts                  # axios + retry/backoff
    │       │   ├── renderer.ts                 # Playwright, pooled contexts
    │       │   ├── robots.ts                   # robots.txt parse + per-UA verdicts
    │       │   ├── sitemap.ts                  # index + gzip + nested sitemaps
    │       │   ├── frontier.ts                 # dedupe, depth, include/exclude
    │       │   └── normalize.ts                # URL canonicalisation + urlHash
    │       ├── extractors/                     # HTML → structured facts
    │       │   ├── meta.ts  headings.ts  links.ts  images.ts
    │       │   ├── schema-org.ts  content.ts  readability.ts
    │       │   └── aeo-signals.ts  geo-signals.ts
    │       ├── rules/                          # deterministic checks, 1 file/check
    │       │   ├── technical/ content/ links/ schema/ aeo/ geo/ security/
    │       │   ├── registry.ts                 # key → rule, mirrors IssueType
    │       │   └── types.ts                    # Rule<Ctx> contract
    │       └── pipeline/
    │           ├── run-audit.ts                # crawl → rules → score → persist
    │           ├── rule-engine.ts              # executes rules → CheckOutcome[]
    │           └── to-issues.ts                # CheckOutcome[] → AuditIssue rows
    │
    ├── scoring/                                # @ufuq/scoring — pure, no I/O
    │   ├── src/
    │   │   ├── types.ts        constants.ts    # weights, curves, caps, bands
    │   │   ├── statistics.ts                   # erfc + log-normal scoring
    │   │   ├── performance.ts                  # CWV lab/field → 0–100
    │   │   ├── category.ts                     # weighted-pass model + caps
    │   │   ├── priority.ts                     # "Fix This First" plan
    │   │   └── index.ts                        # calculateUfuqScore()
    │   └── test/scoring.verify.ts
    │
    ├── ai/                                     # @ufuq/ai
    │   └── src/
    │       ├── provider.ts                     # LLMProvider interface
    │       ├── providers/{anthropic,openai}.ts
    │       ├── prompts/                        # meta, h1, faq-schema, aeo-answer
    │       └── generate-fix.ts                 # issue → validated fix payload
    │
    ├── integrations/                           # @ufuq/integrations
    │   └── src/
    │       ├── psi/         # PageSpeed Insights client + CrUX mapping
    │       ├── gsc/         # OAuth, Search Analytics, URL Inspection
    │       ├── storage/     # S3 put/get/presign for snapshots & PDFs
    │       └── payments/    # provider-agnostic billing port
    │
    ├── shared/                                 # @ufuq/shared
    │   └── src/                                # zod schemas, DTOs, job payloads,
    │                                           # severity/category display maps
    └── ui/                                     # @ufuq/ui — cross-app components
```

## Where each roadmap phase lands

| Phase | Package(s) |
|---|---|
| 1 — Blueprint & DB | `packages/database` |
| 2 — Crawler & engine | `packages/engine`, `packages/scoring`, `apps/worker` |
| 3 — Dashboard | `apps/web`, `packages/ui` |
| 4 — AI & enrichment | `packages/ai`, `packages/integrations` |
| 5 — SaaS & widget | `apps/web` (widget, billing), `apps/worker` (report processor) |

## Conventions

- **Packages ship TypeScript source**, not builds. `main` points at `src/index.ts`;
  Next.js and `tsx` transpile them. No stale `dist/` during development.
- **Relative imports carry the `.ts` extension.** This lets every pure package run
  under `node --experimental-strip-types` with no toolchain, which is how
  `packages/scoring` is tested. Requires `allowImportingTsExtensions` +
  `rewriteRelativeImportExtensions` in `tsconfig.json` (TypeScript ≥ 5.7).
- **`packages/scoring` has zero dependencies and performs no I/O.** It is a pure
  function of its input, so scores are reproducible and cheap to test.
- **One rule per file** in `engine/src/rules/**`, keyed to an `IssueType.key`.
  Adding check #217 means adding one file and one seed row.
