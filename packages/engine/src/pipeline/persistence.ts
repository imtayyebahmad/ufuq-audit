import type { CrawlStore } from '../crawler/store.ts';
import type { ExtractedPage } from '../extractors/page.ts';
import type { AuditIssueRecord } from './to-issues.ts';

/**
 * Persistence port.
 *
 * The engine describes what it needs stored; it never knows how. That keeps
 * `runAudit` runnable against an in-memory implementation in tests and against
 * Postgres in production, with identical code paths — the same reasoning that
 * made `CrawlStore` a port in M2.
 */

export type AuditStatus =
  | 'QUEUED' | 'CRAWLING' | 'ANALYZING' | 'SCORING' | 'ENRICHING'
  | 'COMPLETED' | 'FAILED' | 'CANCELED';

export interface CreateAuditInput {
  projectId: string;
  domainId: string;
  startUrl: string;
  trigger?: 'MANUAL' | 'SCHEDULED' | 'WIDGET' | 'API' | 'WEBHOOK';
  depthProfile?: 'QUICK' | 'STANDARD' | 'DEEP';
  config?: Record<string, unknown>;
  engineVersion?: string;
}

export interface CreatedAudit {
  auditId: string;
  crawlJobId: string;
}

export interface CrawlJobStats {
  status: 'QUEUED' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'FAILED' | 'CANCELED';
  urlsQueued?: number;
  urlsFetched?: number;
  urlsFailed?: number;
  urlsSkipped?: number;
  bytesFetched?: number;
  robotsTxtUrl?: string | null;
  robotsTxtStatus?: number | null;
  robotsTxtContent?: string | null;
  sitemapUrls?: string[];
  sitemapUrlCount?: number;
  startedAt?: Date | null;
  completedAt?: Date | null;
  errorMessage?: string | null;
}

/** Columns written when scoring completes. Mirrors `toAuditScoreFields`. */
export interface AuditScoreFields {
  ufuqScore: number;
  grade: string;
  technicalScore: number | null;
  contentScore: number | null;
  performanceScore: number | null;
  aeoScore: number | null;
  geoScore: number | null;
  securityScore: number | null;
  checksRun: number;
  checksPassed: number;
  criticalCount: number;
  errorCount: number;
  warningCount: number;
  opportunityCount: number;
  scoreBreakdown: unknown;
}

export interface AuditPersistence {
  createAudit(input: CreateAuditInput): Promise<CreatedAudit>;
  /** Frontier store bound to this crawl job. */
  crawlStore(crawlJobId: string): CrawlStore;
  setAuditStatus(auditId: string, status: AuditStatus, patch?: Record<string, unknown>): Promise<void>;
  saveCrawlJob(crawlJobId: string, stats: CrawlJobStats): Promise<void>;
  /** Bulk-insert extracted pages. Returns rows written. */
  savePages(auditId: string, crawlJobId: string, pages: readonly ExtractedPage[]): Promise<number>;
  /** Bulk-insert issues and their per-URL join rows. Returns issues written. */
  saveIssues(auditId: string, issues: readonly AuditIssueRecord[]): Promise<number>;
  finalizeAudit(auditId: string, fields: AuditScoreFields, counts: AuditCounts): Promise<void>;
}

export interface AuditCounts {
  pagesDiscovered: number;
  pagesCrawled: number;
  pagesIndexable: number;
  durationMs: number;
}
