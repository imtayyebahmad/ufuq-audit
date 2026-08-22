import type { Crawler, CrawlSummary } from '../crawler/crawl.ts';
import { evaluateAiCrawlers } from '../crawler/robots.ts';
import type { CrawlStore } from '../crawler/store.ts';
import { extractPages, finalizeSiteWide, type ExtractedPage } from '../extractors/page.ts';
import type { PageUnit, SiteContext, SiteProbes } from '../rules/types.ts';

/**
 * Assembles the `SiteContext` the rule engine runs against.
 *
 * Keeping assembly here means every rule is a pure function of its context —
 * no rule performs I/O, which is what makes the whole engine testable without a
 * network and reproducible for a given crawl.
 */

export interface BuildContextInput {
  crawler: Crawler;
  store: CrawlStore;
  summary: CrawlSummary;
  probes: SiteProbes;
  /** IssueType rows, for per-check tunable thresholds. */
  catalog?: ReadonlyArray<{ key: string; thresholds?: Record<string, unknown> | null }>;
  now?: Date;
}

export async function buildSiteContext(input: BuildContextInput): Promise<SiteContext> {
  const { crawler, store, summary, probes } = input;
  const now = input.now ?? new Date();

  const extracted = extractPages(crawler.crawledPages, summary.origin, now);
  const rows = await store.all();

  const statusByUrl = new Map<string, number>();
  for (const row of rows) {
    if (row.httpStatus !== null) statusByUrl.set(row.url, row.httpStatus);
  }

  const siteWide = finalizeSiteWide(extracted, statusByUrl);

  const extractedByHash = new Map<string, ExtractedPage>(extracted.map((p) => [p.record.urlHash, p]));
  const units: PageUnit[] = rows.map((row) => ({
    url: row.url,
    urlHash: row.urlHash,
    crawl: row,
    extracted: extractedByHash.get(row.urlHash) ?? null,
  }));

  const thresholds: Record<string, Record<string, unknown>> = {};
  for (const entry of input.catalog ?? []) {
    if (entry.thresholds) thresholds[entry.key] = entry.thresholds;
  }

  return {
    origin: summary.origin,
    startUrl: summary.startUrl,
    robots: summary.robots,
    robotsStatus: summary.robotsStatus,
    aiCrawlers: evaluateAiCrawlers(summary.robots),
    sitemapDocuments: summary.sitemapUrls,
    sitemapEntryUrls: new Set(
      rows.filter((r) => r.discoverySource === 'SITEMAP').map((r) => r.url),
    ),
    sitemapErrors: summary.sitemapErrors,
    units,
    pages: extracted,
    siteWide,
    statusByUrl,
    probes,
    thresholds,
    now,
  };
}

export interface ProbeOptions {
  userAgent?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Out-of-band probes: the handful of facts the rules need that a page crawl
 * does not yield. Isolated here so rules stay pure and so a probe failure
 * degrades one check rather than the audit.
 */
export async function probeSite(origin: string, options: ProbeOptions = {}): Promise<SiteProbes> {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const userAgent = options.userAgent ?? 'UfuqAuditBot/1.0';
  const isHttps = origin.startsWith('https:');

  // `RequestRedirect` is a DOM-lib type name and this package compiles against
  // lib "ES2022" only (see tsconfig.json) — spelled out as a literal union
  // instead of pulling in the DOM lib for one type name.
  const get = async (url: string, redirect: 'follow' | 'error' | 'manual' = 'manual') => {
    try {
      return await doFetch(url, {
        method: 'GET',
        redirect,
        headers: { 'User-Agent': userAgent, 'Accept-Encoding': 'gzip, deflate, br' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return null;
    }
  };

  const homepage = await get(origin, 'follow');
  const headers: Record<string, string> = {};
  if (homepage) {
    homepage.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    await homepage.arrayBuffer().catch(() => undefined);
  }

  // fetch() transparently decompresses and strips content-encoding, so a
  // present-and-decoded body is the observable signal, not the header.
  const textCompressionEnabled =
    headers['content-encoding'] !== undefined ||
    (homepage?.headers.get('content-encoding') ?? null) !== null;

  let httpsEnforced = false;
  if (isHttps) {
    const httpUrl = origin.replace(/^https:/, 'http:');
    const response = await get(httpUrl, 'manual');
    if (response && response.status >= 300 && response.status < 400) {
      httpsEnforced = (response.headers.get('location') ?? '').startsWith('https:');
    }
  }

  const llms = await get(new URL('/llms.txt', origin).toString(), 'follow');
  const llmsTxtPresent = llms?.status === 200;
  if (llms) await llms.arrayBuffer().catch(() => undefined);

  return {
    httpsEnforced,
    isHttps,
    headers,
    llmsTxtPresent,
    // Certificate inspection needs a raw TLS socket; wired in M6 alongside the
    // worker. Null keeps the two TLS checks Not Applicable rather than guessing.
    tlsValid: null,
    tlsDaysToExpiry: null,
    textCompressionEnabled,
  };
}
