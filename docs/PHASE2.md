# Phase 2 — Crawler Engine & BullMQ Pipeline

Turns a URL into a scored `Audit`. Phase 1 built the destination (schema, catalog,
scoring); Phase 2 builds the road to it.

**In scope:** crawler, queue topology, rule engine, persistence, enrichment isolation.
**Out of scope:** dashboard (Phase 3), AI generation itself (Phase 4) — but the
recommendation contract is fixed here so Phase 4 slots in without a migration.

---

## 1. Queue topology

Five queues on one Redis. Separate queues, not priorities, because each has a
different concurrency ceiling and a different failure meaning.

| Queue | Job | Concurrency | Retries | Failure means |
|---|---|---|---|---|
| `audit` | `audit.run` | 4/worker | 2 | audit fails |
| `crawl` | `crawl.run` | plan-derived | 3 (resumable) | audit fails |
| `analyze` | `analyze.run` | 8/worker | 2 | audit fails |
| `enrich` | `enrich.psi`, `enrich.gsc` | 2, rate-limited | 5, backoff | **category N/A, audit still succeeds** |
| `ai` | `ai.fix` | 4, rate-limited | 3 | issue keeps deterministic `howToFix` |
| `report` | `report.pdf` | 2 | 2 | report fails, audit intact |

That last column is the load-bearing part. Enrichment and AI are **non-blocking
side quests**. Nothing they do can fail an audit.

### Why one `crawl.run` job per audit, not one job per URL

Per-URL jobs look more BullMQ-idiomatic and are the obvious first instinct. They
lose on two counts:

1. **The frontier is dynamic.** URLs are discovered mid-crawl, so BullMQ flows
   (which need children declared upfront) do not fit, and "am I done?" becomes a
   distributed-counter problem with races at the tail.
2. **Politeness is per-host.** Rate limiting across N independent jobs means a
   shared Redis token bucket on every single fetch.

Instead: one orchestrator job per audit that owns an in-process concurrency pool
and a per-host token bucket, reading its frontier from the **`CrawlUrl` table**.
State lives in Postgres, not in the job payload, so a worker crash resumes by
re-querying `CrawlUrl WHERE status IN (PENDING, IN_PROGRESS)`. Retry is
idempotent by construction.

```
audit.run ──> crawl.run ──> analyze.run ──> [COMPLETED]
                                 │
                                 ├──> enrich.psi ─┐
                                 ├──> enrich.gsc ─┼──> rescore ──> [COMPLETED]
                                 └──> ai.fix (N)  ─┘   (idempotent)
```

---

## 2. Audit state machine

```
QUEUED ──> CRAWLING ──> ANALYZING ──> SCORING ──> ENRICHING ──> COMPLETED
   │           │            │            │            │
   └───────────┴────────────┴────────────┴────────────┴──> FAILED / CANCELED
```

`ENRICHING` is the interesting state: **the score is already published and
usable**, just provisional. The UI badges it; enrichment either refines it or
times out and leaves it as-is. Users see a score in seconds, not minutes.

Cancellation is cooperative — the orchestrator checks `audit.status` between
batches and unwinds cleanly rather than being killed mid-write.

---

## 3. Crawler

### Frontier and normalisation

`normalize.ts` is the highest-leverage file in the crawler. Every dedupe,
canonical comparison, and orphan calculation depends on two URLs that mean the
same thing hashing the same way:

- lowercase scheme + host, punycode, strip default ports
- drop fragments; strip tracking params (`utm_*`, `gclid`, `fbclid`, `mc_eid`)
- sort remaining query params
- resolve relative against the response URL, not the request URL (redirects)
- trailing-slash policy detected once per site, then applied consistently
- `urlHash = sha256(normalizedUrl)` — the btree-safe key already in the schema

Dedupe is `@@unique([crawlJobId, urlHash])`. The database is the dedupe set; no
parallel Redis structure to fall out of sync.

### Politeness

- `robots.txt` parsed once, evaluated per user-agent (the same parser serves the
  GEO module's AI-crawler checks — one implementation, two consumers)
- per-host token bucket; `Crawl-delay` honoured when present
- concurrency from `Plan.crawlConcurrency` (2 → 16 by tier)
- hard caps on `maxPages`, `maxDepth`, total bytes, and wall-clock

### Rendering tiers

Static-first via axios + cheerio. Escalate a page to Playwright only when all of:

1. the plan allows it (`Plan.jsRenderingEnabled`, Pro and above), **and**
2. a heuristic flags it — near-empty `<body>` text with heavy script payload, or
   a known SPA root marker

Browser contexts are pooled and capped. Unbounded Playwright is the fastest way
to OOM a worker — as this machine has already demonstrated with npm.

---

## 4. Rule engine

One file per check, keyed to `IssueType.key`. A rule returns a verdict, never a
score — scoring stays entirely inside `@ufuq/scoring`.

```ts
interface RuleVerdict {
  applicable: boolean;      // false => excluded from the denominator entirely
  failed: boolean;
  evidence?: Record<string, unknown>;  // { found, expected } for the UI
}

type Rule =
  | { key: string; scope: 'SITE'; evaluate(ctx: SiteContext): RuleVerdict }
  | { key: string; scope: 'PAGE'; evaluate(ctx: PageContext, site: SiteContext): RuleVerdict };
```

`applicable: false` is not a nicety — it is what stops "no Product schema" from
penalising a blog. It maps straight onto the `applicableUnits: 0` path that
`@ufuq/scoring` already handles.

Aggregation is mechanical:

```
PAGE  rules: applicableUnits = count(applicable), failedUnits = count(failed)
SITE  rules: applicableUnits = applicable ? 1 : 0, failedUnits = failed ? 1 : 0
           ↓
     CheckOutcome[]  ──> calculateUfuqScore() ──> toAuditScoreFields()
           ↓
     AuditIssue (one per failing check) + AuditIssuePage (per affected URL)
```

**Registry drift guard.** On worker boot, assert
`registry.keys() === IssueType.where(isActive).keys()`. A seeded check with no
rule silently scores as a pass and inflates every customer's score; a rule with
no seed row throws on insert. Both are caught at startup, not in production.
This mirrors the check already enforced in `seed/verify.ts`.

---

## 5. Enrichment isolation

Per your alignment note — PSI and GSC are strictly post-crawl, strictly optional.

```
analyze.run  ──> score with PERFORMANCE = N/A ──> publish provisional score
             └──> enqueue enrich.psi, enrich.gsc  (fire and forget)
                        ↓ (when both settle, or 90s timeout)
                  rescore ──> final score
```

- **Never in the crawl path.** A PSI 429 or a revoked GSC token cannot slow or
  fail a crawl.
- **Own rate limiters.** PSI is quota-limited per key; GSC per property. Both use
  BullMQ's limiter with exponential backoff, capped at 5 attempts.
- **Failure degrades, never breaks.** No PSI data → `PERFORMANCE` stays N/A → its
  15% is redistributed across the other five categories. This is exactly the
  behaviour verified in `scoring.verify.ts` §5, where Technical reweights
  0.25 → 0.2941. An upstream outage must never cost a customer 15 points.
- **GSC is enrichment, not scoring.** Search Analytics and URL Inspection annotate
  issues with real impressions and Google's actual indexing verdict. They
  reorder the action plan by business impact; they do not feed the Ufuq Score.
  Keeping them out of the score is what keeps it reproducible.

Rescoring is idempotent — `calculateUfuqScore` is a pure function, so re-running
it on the same inputs is safe at any point.

---

## 6. AI recommendation contract

Fixed now so Phase 4 is additive. Persisted to `AuditIssue.recommendationPayload`,
which already exists in the schema alongside `aiFixStatus`, `aiModel`,
`aiTokensUsed`.

```ts
interface FixPayload {
  issueKey: string;
  promptKey: string;          // IssueType.aiPromptKey
  model: string;
  generatedAt: string;        // ISO-8601
  fixes: Array<{
    url: string;
    kind: 'META_TAG' | 'HEADING' | 'JSON_LD' | 'CONTENT_BLOCK'
        | 'HTTP_HEADER' | 'ROBOTS_DIRECTIVE' | 'ATTRIBUTE';
    target: string;           // CSS selector, header name, or JSON pointer
    current: string | null;   // what we crawled
    proposed: string;         // what to ship
    format: 'text' | 'html' | 'json' | 'conf';
    rationale: string;
    confidence: number;       // 0-1
  }>;
}
```

Rules for the layer:

- **Zod-validated before persistence.** A malformed LLM response fails the job,
  never reaches the database, and never reaches a copy-to-clipboard button.
- **Structurally verified, not just parsed.** `JSON_LD` output is re-parsed and
  re-validated against the same schema rules the audit uses. A fix that would
  fail our own `schema.jsonld.invalid` check never ships.
- **Grounded in crawl data.** Prompts receive the real extracted page content,
  never the URL alone. The model rewrites what exists; it does not invent a page.
- **`current` is always populated** so the UI can render a diff rather than a
  bare suggestion.

Coverage today: **35 of 80 checks** carry an `aiPromptKey`, across 31 distinct
templates, with at least one in every score bucket (enforced in `verify.ts` §2b).
The other 45 are deterministic — a redirect chain has one correct fix and does
not need a language model.

---

## 7. Failure handling

| Failure | Response |
|---|---|
| Single URL fetch fails | 3 retries w/ backoff, mark `CrawlUrl.ERROR`, continue |
| Worker crash mid-crawl | Resume from `CrawlUrl` state; no lost progress |
| Robots blocks everything | Complete with a CRITICAL issue, not a failed audit |
| Zero pages crawled | `FAILED` with a diagnostic — a 0 score would be a lie |
| PSI / GSC unavailable | Category N/A, weights renormalise, audit succeeds |
| AI generation fails | `aiFixStatus: FAILED`, deterministic `howToFix` still shown |
| Quota exceeded | Reject at enqueue time, before any work is done |

---

## 8. Build order

| # | Milestone | Exit criterion |
|---|---|---|
| M1 | `normalize.ts`, `robots.ts`, `sitemap.ts` | Unit-tested against real-world edge cases |
| M2 | Static fetcher + frontier + `CrawlUrl` persistence | Crawls 100 pages of a live site, resumable |
| M3 | Extractors → `AuditPage` | Every schema field populated from a real crawl |
| M4 | Rule engine + all 80 rules + registry guard | Boot assertion passes; `CheckOutcome[]` produced |
| M5 | Wire to `@ufuq/scoring` → persist `AuditIssue` | End-to-end score on a real domain |
| M6 | BullMQ workers, state machine, cancellation | Concurrent audits, crash-resumable |
| M7 | Playwright tier | JS-rendered SPA crawls correctly |
| M8 | `enrich.psi` / `enrich.gsc` + rescore | Provisional → final score transition |

M1–M5 can run without Redis at all (direct function calls), which keeps the rule
work testable before any infrastructure exists — the same approach that let
Phase 1 be verified with zero dependencies installed.

---

## 9. Local prerequisite

Phase 2 needs Redis, Postgres, and a working Prisma client. On this machine a
root-level `npm install` OOMs (~3.7 GB free of 16 GB), so `packages/database`
deps are still uninstalled. Options, in order of preference:

1. Install per-package (`npm install` inside `packages/database` alone) — the
   scoped-install approach that succeeded for `apps/web`
2. Free memory / raise the pagefile, then install normally
3. Run Postgres + Redis via Docker Compose and keep Node deps minimal

This is a real blocker for M5 onward, not a formality.
