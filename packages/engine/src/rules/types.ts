import type { CrawlUrlRecord } from '../crawler/store.ts';
import type { AiCrawlerVerdict, RobotsTxt } from '../crawler/robots.ts';
import type { ExtractedPage, SiteWideResult } from '../extractors/page.ts';

/**
 * Rule contract.
 *
 * A rule returns a verdict, never a score. Scoring lives entirely in
 * @ufuq/scoring, which keeps the number reproducible and lets rules be written
 * (and read) as plain predicates about a page.
 */

export interface RuleVerdict {
  /**
   * False excludes this unit from the denominator entirely.
   *
   * This is not a nicety — it is what stops "no Product schema" from
   * penalising a blog. It maps onto `applicableUnits: 0` in the scoring engine.
   */
  applicable: boolean;
  failed: boolean;
  /** Proof shown in the UI: `{ found, expected }`. */
  evidence?: Record<string, unknown>;
}

export const PASS: RuleVerdict = { applicable: true, failed: false };
export const NOT_APPLICABLE: RuleVerdict = { applicable: false, failed: false };

export function fail(evidence?: Record<string, unknown>): RuleVerdict {
  return { applicable: true, failed: true, evidence };
}

/**
 * One crawled URL.
 *
 * `extracted` is null when there is no HTML to analyse — a 404, a redirect, a
 * PDF, a robots-blocked URL. Rules that need markup declare themselves
 * not-applicable in that case; rules about status codes and redirects do their
 * work on `crawl` alone. Treating "a page" as "a URL we attempted" rather than
 * "a URL that returned HTML" is what lets both kinds share one iteration.
 */
export interface PageUnit {
  url: string;
  urlHash: string;
  crawl: CrawlUrlRecord;
  extracted: ExtractedPage | null;
}

/** Results of the out-of-band probes the rules need but cannot perform. */
export interface SiteProbes {
  /** http:// redirects to https:// with a 301. */
  httpsEnforced: boolean;
  /** The audited origin is itself https. */
  isHttps: boolean;
  /** Homepage response headers, lowercased. */
  headers: Record<string, string>;
  llmsTxtPresent: boolean;
  /** Null when not measurable (plain HTTP, or probe skipped). */
  tlsValid: boolean | null;
  tlsDaysToExpiry: number | null;
  /** Content-Encoding observed on an HTML response. */
  textCompressionEnabled: boolean;
}

export interface SiteContext {
  origin: string;
  startUrl: string;

  robots: RobotsTxt;
  robotsStatus: number | null;
  aiCrawlers: AiCrawlerVerdict[];

  /** Sitemap documents successfully parsed. */
  sitemapDocuments: string[];
  /** Page URLs listed across every sitemap. */
  sitemapEntryUrls: Set<string>;
  sitemapErrors: string[];

  units: PageUnit[];
  /** Units that yielded HTML — the common case for content rules. */
  pages: ExtractedPage[];
  siteWide: SiteWideResult;
  statusByUrl: ReadonlyMap<string, number>;

  probes: SiteProbes;
  /** Tunable rule inputs, keyed by IssueType.key. Rules never hardcode. */
  thresholds: Record<string, Record<string, unknown>>;
  now: Date;
}

export interface SiteRule {
  key: string;
  scope: 'SITE';
  evaluate(site: SiteContext): RuleVerdict;
  /**
   * Optional explicit denominator/numerator, for site-scope checks whose
   * prevalence is genuinely per-URL (robots-blocked pages, for instance).
   */
  units?(site: SiteContext): { applicable: number; failed: number };
}

export interface PageRule {
  key: string;
  scope: 'PAGE';
  evaluate(unit: PageUnit, site: SiteContext): RuleVerdict;
}

export type Rule = SiteRule | PageRule;

// ---------------------------------------------------------------------------
//  Threshold helpers
// ---------------------------------------------------------------------------

export function threshold(site: SiteContext, key: string, name: string): unknown {
  return site.thresholds[key]?.[name];
}

export function numericThreshold(site: SiteContext, key: string, name: string, fallback: number): number {
  const value = threshold(site, key, name);
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function listThreshold(site: SiteContext, key: string, name: string, fallback: string[]): string[] {
  const value = threshold(site, key, name);
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : fallback;
}

/** Shorthand: only applicable when the unit produced HTML. */
export function withHtml(
  unit: PageUnit,
  evaluate: (page: ExtractedPage) => RuleVerdict,
): RuleVerdict {
  if (unit.extracted === null) return NOT_APPLICABLE;
  return evaluate(unit.extracted);
}

/** Shorthand: only applicable for indexable HTML pages. */
export function withIndexableHtml(
  unit: PageUnit,
  evaluate: (page: ExtractedPage) => RuleVerdict,
): RuleVerdict {
  if (unit.extracted === null) return NOT_APPLICABLE;
  if (!unit.extracted.record.isIndexable) return NOT_APPLICABLE;
  return evaluate(unit.extracted);
}
