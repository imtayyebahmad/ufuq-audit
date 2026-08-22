# Check Catalog

Generated from the seed catalog — 80 MVP checks across 8 engines and 6 score buckets.
Do not edit by hand; run `pnpm --filter @ufuq/database docs:checks`.

🔴 Critical · 🟠 Error · 🟡 Warning · 🔵 Opportunity

| Bucket | Score weight | Checks | Bucket weight | Critical |
|---|---|---|---|---|
| TECHNICAL_SEO | 25% | 22 | 296.5 | 5 |
| CONTENT_SEO | 20% | 22 | 161 | 1 |
| PERFORMANCE | 15% | 6 | 22 | 0 |
| AEO | 15% | 10 | 61.5 | 0 |
| GEO | 15% | 12 | 137 | 2 |
| SECURITY | 10% | 8 | 94.5 | 2 |

## TECHNICAL_SEO — 25% of the Ufuq Score

| | Key | Check | Engine | Scope | Weight | Effort |
|---|---|---|---|---|---|---|
| 🔴 | `tech.indexability.noindex` | Page is set to noindex | technical | PAGE | 10 | LOW |
| 🔴 | `tech.robots.blocks-site` | robots.txt blocks the entire site | technical | SITE | 10 | LOW |
| 🔴 | `tech.status.5xx` | Page returns a 5xx server error | technical | PAGE | 10 | HIGH |
| 🔴 | `tech.indexability.blocked-by-robots` | Page is blocked by robots.txt | technical | PAGE | 9 | LOW |
| 🔴 | `tech.redirect.loop` | Redirect loop detected | technical | PAGE | 9 | MEDIUM |
| 🟠 | `links.internal.broken` | Broken internal links | links | PAGE | 8 | MEDIUM |
| 🟠 | `tech.status.4xx` | Page returns a 4xx error | technical | PAGE | 8 | MEDIUM |
| 🟠 | `tech.canonical.missing` | Canonical tag is missing | technical | PAGE | 7 | LOW |
| 🟠 | `tech.canonical.points-to-non-200` | Canonical points to a broken or redirected URL | technical | PAGE | 7 | MEDIUM |
| 🟠 | `tech.sitemap.missing` | XML sitemap is missing | technical | SITE | 7 | LOW |
| 🟠 | `links.orphan-page` | Orphan page | links | PAGE | 6 | MEDIUM |
| 🟠 | `tech.robots.missing` | robots.txt is missing | technical | SITE | 6 | LOW |
| 🟠 | `tech.sitemap.invalid` | XML sitemap is invalid or oversized | technical | SITE | 6 | MEDIUM |
| 🟠 | `tech.url.inconsistent-host-or-slash` | Inconsistent host or trailing-slash handling | technical | SITE | 6 | MEDIUM |
| 🟡 | `links.click-depth-excessive` | Page is buried too deep | links | PAGE | 5 | MEDIUM |
| 🟡 | `tech.sitemap.url-not-indexable` | Sitemap contains non-indexable URLs | technical | PAGE | 5 | LOW |
| 🟡 | `links.external.broken` | Broken external links | links | PAGE | 4 | LOW |
| 🟡 | `tech.canonical.non-self-referencing` | Canonical points to a different page | technical | PAGE | 4 | MEDIUM |
| 🟡 | `tech.redirect.chain` | Redirect chain detected | technical | PAGE | 4 | LOW |
| 🟡 | `tech.redirect.temporary` | Permanent move served as a temporary redirect | technical | PAGE | 4 | LOW |
| 🟡 | `links.internal.nofollow` | Internal links marked nofollow | links | PAGE | 3 | LOW |
| 🔵 | `links.anchor.generic` | Generic anchor text | links | PAGE | 3 | MEDIUM |

## CONTENT_SEO — 20% of the Ufuq Score

| | Key | Check | Engine | Scope | Weight | Effort |
|---|---|---|---|---|---|---|
| 🔴 | `content.title.missing` | Title tag is missing or empty | content | PAGE | 9 | LOW |
| 🟠 | `content.duplicate` | Duplicate body content | content | PAGE | 7 | HIGH |
| 🟠 | `content.h1.missing` | H1 heading is missing | content | PAGE | 7 | LOW |
| 🟠 | `content.meta.missing` | Meta description is missing | content | PAGE | 7 | LOW |
| 🟠 | `content.title.duplicate` | Duplicate title tags | content | PAGE | 7 | MEDIUM |
| 🟠 | `schema.jsonld.invalid` | Invalid JSON-LD | schema | PAGE | 7 | MEDIUM |
| 🟡 | `content.thin` | Thin content | content | PAGE | 6 | HIGH |
| 🟡 | `schema.missing` | No structured data | schema | PAGE | 6 | MEDIUM |
| 🟡 | `content.image.alt-missing` | Images missing alt attributes | content | PAGE | 5 | MEDIUM |
| 🟡 | `content.meta.duplicate` | Duplicate meta descriptions | content | PAGE | 5 | MEDIUM |
| 🟡 | `content.title.length` | Title tag is too short or too long | content | PAGE | 5 | LOW |
| 🟡 | `schema.article.incomplete` | Article markup is incomplete | schema | PAGE | 5 | MEDIUM |
| 🟡 | `schema.product.incomplete` | Product markup is incomplete | schema | PAGE | 5 | MEDIUM |
| 🟡 | `content.h1.multiple` | Multiple H1 headings | content | PAGE | 4 | LOW |
| 🟡 | `content.heading.hierarchy-broken` | Heading hierarchy skips levels | content | PAGE | 4 | MEDIUM |
| 🟡 | `content.lang-missing` | HTML lang attribute is missing | content | PAGE | 4 | LOW |
| 🟡 | `content.meta.length` | Meta description is too short or too long | content | PAGE | 4 | LOW |
| 🟡 | `schema.duplicate-conflicting` | Conflicting structured data blocks | schema | PAGE | 4 | MEDIUM |
| 🔵 | `schema.breadcrumb.missing` | BreadcrumbList markup is missing | schema | PAGE | 4 | LOW |
| 🔵 | `schema.faq.missing` | FAQPage markup is missing | schema | PAGE | 4 | LOW |
| 🔵 | `content.opengraph.incomplete` | Incomplete social share tags | content | PAGE | 3 | LOW |
| 🔵 | `content.readability-poor` | Content is hard to read | content | PAGE | 3 | HIGH |

## PERFORMANCE — 15% of the Ufuq Score

| | Key | Check | Engine | Scope | Weight | Effort |
|---|---|---|---|---|---|---|
| 🟡 | `perf.compression.missing` | Text compression is not enabled | performance | SITE | 5 | LOW |
| 🟡 | `perf.render-blocking` | Render-blocking resources | performance | PAGE | 5 | MEDIUM |
| 🟡 | `perf.image.missing-dimensions` | Images without width and height | performance | PAGE | 4 | LOW |
| 🟡 | `perf.payload.excessive` | Excessive page weight | performance | PAGE | 4 | HIGH |
| 🔵 | `perf.cache-headers.missing` | Inefficient cache policy | performance | SITE | 4 | MEDIUM |
| 🔵 | `perf.image.unoptimized` | Unoptimized images | performance | PAGE | 4 | MEDIUM |

## AEO — 15% of the Ufuq Score

| | Key | Check | Engine | Scope | Weight | Effort |
|---|---|---|---|---|---|---|
| 🟠 | `aeo.answer.missing-direct` | No direct answer to the page question | aeo | PAGE | 8 | MEDIUM |
| 🟠 | `aeo.answer.buried` | Answer is buried below the fold | aeo | PAGE | 7 | MEDIUM |
| 🟡 | `aeo.heading.no-questions` | No question-form headings | aeo | PAGE | 6 | MEDIUM |
| 🟡 | `aeo.answer.too-long` | Answer passages are too long to quote | aeo | PAGE | 5 | MEDIUM |
| 🟡 | `aeo.citation.unsourced-claims` | Factual claims without sources | aeo | PAGE | 5 | HIGH |
| 🟡 | `aeo.definition.missing` | Key term is never defined | aeo | PAGE | 5 | MEDIUM |
| 🟡 | `aeo.content.wall-of-text` | Wall-of-text formatting | aeo | PAGE | 4 | MEDIUM |
| 🔵 | `aeo.faq.section-missing` | No FAQ section | aeo | PAGE | 5 | MEDIUM |
| 🔵 | `aeo.structure.no-lists-or-tables` | No lists or tables in long content | aeo | PAGE | 4 | MEDIUM |
| 🔵 | `aeo.summary.missing` | No summary or key-takeaways block | aeo | PAGE | 4 | MEDIUM |

## GEO — 15% of the Ufuq Score

| | Key | Check | Engine | Scope | Weight | Effort |
|---|---|---|---|---|---|---|
| 🔴 | `geo.crawler.claudebot-blocked` | ClaudeBot is blocked | geo | SITE | 9 | LOW |
| 🔴 | `geo.crawler.gptbot-blocked` | GPTBot is blocked | geo | SITE | 9 | LOW |
| 🟠 | `geo.entity.organization-schema-missing` | Organization schema is missing | geo | SITE | 8 | LOW |
| 🟠 | `geo.crawler.google-extended-blocked` | Google-Extended is blocked | geo | SITE | 7 | LOW |
| 🟠 | `geo.crawler.oai-searchbot-blocked` | OAI-SearchBot is blocked | geo | SITE | 7 | LOW |
| 🟠 | `geo.crawler.perplexitybot-blocked` | PerplexityBot is blocked | geo | SITE | 7 | LOW |
| 🟡 | `geo.eeat.author-missing` | Content has no identified author | geo | PAGE | 6 | HIGH |
| 🟡 | `geo.eeat.no-trust-pages` | Missing trust pages | geo | SITE | 5 | MEDIUM |
| 🟡 | `geo.entity.sameas-missing` | No sameAs entity links | geo | SITE | 5 | LOW |
| 🟡 | `geo.freshness.stale` | Content is stale | geo | PAGE | 5 | HIGH |
| 🔵 | `geo.citation.no-statistics` | No citable data points | geo | PAGE | 4 | HIGH |
| 🔵 | `geo.llms-txt.missing` | llms.txt is missing | geo | SITE | 4 | LOW |

## SECURITY — 10% of the Ufuq Score

| | Key | Check | Engine | Scope | Weight | Effort |
|---|---|---|---|---|---|---|
| 🔴 | `sec.https.not-enforced` | HTTPS is not enforced | security | SITE | 9 | MEDIUM |
| 🔴 | `sec.ssl.invalid` | TLS certificate is invalid | security | SITE | 9 | MEDIUM |
| 🟠 | `sec.mixed-content` | Mixed content | security | PAGE | 7 | MEDIUM |
| 🟠 | `sec.ssl.expiring` | TLS certificate expires soon | security | SITE | 7 | LOW |
| 🟡 | `sec.hsts.missing` | HSTS header is missing | security | SITE | 5 | LOW |
| 🟡 | `sec.headers.missing` | Baseline security headers are missing | security | SITE | 4 | LOW |
| 🔵 | `sec.csp.missing` | Content-Security-Policy is missing | security | SITE | 4 | MEDIUM |
| 🔵 | `sec.server.version-exposed` | Server software version is exposed | security | SITE | 3 | LOW |

## AI-assisted fixes

35 of 80 checks route through the AI fix layer:

| Check | Prompt template |
|---|---|
| `tech.robots.missing` | `robots.generate` |
| `tech.canonical.missing` | `canonical.suggest` |
| `content.title.missing` | `title.generate` |
| `content.title.duplicate` | `title.differentiate` |
| `content.title.length` | `title.generate` |
| `content.meta.missing` | `meta-description.generate` |
| `content.meta.duplicate` | `meta-description.differentiate` |
| `content.meta.length` | `meta-description.generate` |
| `content.h1.missing` | `h1.generate` |
| `content.image.alt-missing` | `image-alt.generate` |
| `content.thin` | `content.expand-outline` |
| `content.opengraph.incomplete` | `opengraph.generate` |
| `content.readability-poor` | `content.simplify` |
| `links.anchor.generic` | `anchor-text.rewrite` |
| `schema.jsonld.invalid` | `schema.repair` |
| `schema.missing` | `schema.generate` |
| `schema.breadcrumb.missing` | `schema.breadcrumb` |
| `schema.article.incomplete` | `schema.article` |
| `schema.product.incomplete` | `schema.product` |
| `schema.faq.missing` | `schema.faq` |
| `perf.render-blocking` | `perf.resource-hints` |
| `perf.cache-headers.missing` | `perf.cache-policy` |
| `aeo.answer.missing-direct` | `aeo.direct-answer` |
| `aeo.answer.buried` | `aeo.direct-answer` |
| `aeo.answer.too-long` | `aeo.condense-answer` |
| `aeo.heading.no-questions` | `aeo.question-headings` |
| `aeo.faq.section-missing` | `aeo.faq-generate` |
| `aeo.definition.missing` | `aeo.definition` |
| `aeo.structure.no-lists-or-tables` | `aeo.structure-content` |
| `aeo.summary.missing` | `aeo.summary` |
| `geo.llms-txt.missing` | `geo.llms-txt` |
| `geo.entity.organization-schema-missing` | `geo.organization-schema` |
| `sec.hsts.missing` | `sec.headers-config` |
| `sec.csp.missing` | `sec.csp-policy` |
| `sec.headers.missing` | `sec.headers-config` |

Engine → score bucket mapping:

```
TECHNICAL_SEO    -> TECHNICAL_SEO
CONTENT_SEO      -> CONTENT_SEO
INTERNAL_LINKS   -> TECHNICAL_SEO
SCHEMA           -> CONTENT_SEO
AEO              -> AEO
GEO              -> GEO
PERFORMANCE      -> PERFORMANCE
SECURITY         -> SECURITY
```
