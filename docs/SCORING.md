# The Ufuq Score

`packages/scoring` — a pure, dependency-free, I/O-free function.

```ts
import { calculateUfuqScore, toAuditScoreFields } from '@ufuq/scoring';

const result = calculateUfuqScore({ checks, performance, pagesCrawled });
await prisma.audit.update({ where: { id }, data: toAuditScoreFields(result) });
```

## 1. Category weights

| Category | Weight |
|---|---|
| Technical SEO | 25% |
| Content SEO | 20% |
| Performance | 15% |
| AEO | 15% |
| GEO / AI Visibility | 15% |
| Security | 10% |

## 2. Per-check scoring — the weighted-pass model

Each check reports `applicableUnits` (pages it could apply to) and `failedUnits`
(pages that failed). `SITE`-scope checks use 1/1.

```
prevalence       = failedUnits / applicableUnits
failureIntensity = prevalence ^ exponent(severity)
checkScore       = 1 - failureIntensity
effectiveWeight  = IssueType.weight × severityMultiplier(severity)

categoryScore    = 100 × Σ(effectiveWeight × checkScore) / Σ(effectiveWeight)
```

`severityMultiplier` = CRITICAL 3 / ERROR 2 / WARNING 1 / OPPORTUNITY 0.5.

The **prevalence exponent** (CRITICAL 0.35 → OPPORTUNITY 0.9) makes the curve
concave for severe checks. A `noindex` on 5% of pages is not "5% of a problem" —
at exponent 0.35 it costs ~30% of that check. Opportunities stay near-linear,
because partial adoption of an optional win really is partial value.

This model was chosen over a penalty accumulator because it is **explainable**:
the number is "you passed X of Y weighted checks", and every point traces back to
a named check via `categories[c].contributions`, persisted to
`Audit.scoreBreakdown`.

## 3. Severity caps

An unresolved CRITICAL caps its category at **59** (cannot leave the red band);
a widespread ERROR caps it at **84** (cannot reach green). ERROR caps only fire
above 25% prevalence, so one bad page out of 5,000 does not cap a category.

This exists to prevent "97/100 — but your homepage is noindexed", which destroys
trust in the score faster than any weighting mistake. A cap is only *recorded* in
`capApplied` when it actually clamped a higher raw score.

## 4. Performance

Scored from measurements, not checks, on Lighthouse's log-normal curve
(`statistics.ts`), so our numbers reconcile with what a customer sees in
PageSpeed Insights. Verified control points: LCP 2500ms → 90, 4000ms → 50;
CLS 0.1 → 90, 0.25 → 50; INP 200ms → 90.

- **Field (CrUX)** — LCP 35% / INP 30% / CLS 25% / TTFB 10%
- **Lab** — the PSI-reported Lighthouse score when present, else the Lighthouse
  v10 composite (TBT 30% / LCP 25% / CLS 25% / FCP 10% / SI 10%)
- **Blend** — 60% field / 40% lab when both exist; whichever exists otherwise
- Metric result is then blended 75/25 with the PERFORMANCE rule-engine checks

## 5. Not Applicable ≠ zero

A category with no scoreable data (PSI outage, no articles to check Article
schema) is marked `applicable: false` and its weight is **redistributed
proportionally** across the rest. An upstream API failure must never silently
cost a customer 15 points.

With PERFORMANCE unavailable, Technical SEO reweights 0.25 → 0.2941.

## 6. "Fix This First"

`pointsRecoverable` is computed **exactly**, by re-running the entire pipeline
with the candidate check forced to pass. An approximation would drift from the
headline score once renormalisation and caps are involved — and "fix this to gain
6.2 points" is only credible if fixing it gains 6.2 points.

Ranking then discounts by effort and boosts by urgency:

```
priorityScore = pointsRecoverable × urgency(severity) / effortCost(effort)
```

so a one-line `robots.txt` fix outranks a site-wide content rewrite of equal
nominal value. Ties break deterministically on key.

Note that individual `pointsRecoverable` values do **not** sum to the total gap —
caps and renormalisation make fixes interact. Each figure is the exact marginal
value of that fix alone.

## 7. Guarantees (all covered by `test/scoring.verify.ts`)

- **Bounded** to 0–100; **monotonic** — fixing a check can never lower the score
  (fuzz-tested across 200 randomised sites × every failing check)
- **Reproducible** — pure function; `algorithmVersion` is stamped on every result
  so historical audits are never silently re-scored
- **Grade bands** — A+ ≥95, A ≥90, B ≥80, C ≥70, D ≥60, E ≥50, F <50

Run the suite with no dependencies installed:

```bash
node --experimental-strip-types packages/scoring/test/scoring.verify.ts
```

## 8. Changing the weights

Edit `constants.ts` **and bump `ALGORITHM_VERSION`**. Historical audits keep
their own weights inside `Audit.scoreBreakdown` and are never retro-scored —
otherwise a customer's chart would rewrite its own history.
