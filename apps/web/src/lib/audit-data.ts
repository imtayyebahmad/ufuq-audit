import type { IssueTypeSeed } from '@ufuq/catalog';
import type { UfuqScoreResult } from '@ufuq/scoring';
import { getPrisma, isDatabaseConfigured } from './db';
import { buildDemoAudit } from './demo-audit';

/**
 * Normalized view model the dashboard renders from — identical shape whether
 * the data came from Postgres or from the in-memory demo fallback. This is
 * what lets `OverviewDashboard` be a single component with no branching on
 * where its data came from: the branching happens once, here, at the edge.
 */
export interface AuditOverviewViewModel {
  /** Where this data actually came from — surfaced in the UI, never hidden. */
  source: 'DATABASE' | 'MOCK';
  /** Present only for DATABASE: why the real lookup fell back, if it did. */
  fallbackReason?: string;
  auditId: string;
  projectId: string;
  domain: string;
  status: AuditLifecycleStatus;
  startUrl: string;
  pagesCrawled: number;
  pagesDiscovered: number;
  result: UfuqScoreResult | null;
  catalog: Map<string, IssueTypeSeed>;
  queuedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
}

export type AuditLifecycleStatus =
  | 'QUEUED' | 'CRAWLING' | 'ANALYZING' | 'SCORING' | 'ENRICHING'
  | 'COMPLETED' | 'FAILED' | 'CANCELED';

/** Statuses where the score is still provisional and worth polling for. */
export const IN_PROGRESS_STATUSES: readonly AuditLifecycleStatus[] = [
  'QUEUED', 'CRAWLING', 'ANALYZING', 'SCORING', 'ENRICHING',
];

interface AuditRow {
  id: string;
  projectId: string;
  domainId: string;
  status: string;
  startUrl: string;
  ufuqScore: number | null;
  grade: string | null;
  scoreBreakdown: unknown;
  checksRun: number;
  checksPassed: number;
  criticalCount: number;
  errorCount: number;
  warningCount: number;
  opportunityCount: number;
  pagesCrawled: number;
  pagesDiscovered: number;
  queuedAt: Date | null;
  completedAt: Date | null;
  errorMessage: string | null;
  domain?: { hostname: string } | null;
}

/**
 * Reconstruct a `UfuqScoreResult` from a persisted `Audit` row.
 *
 * The row's `scoreBreakdown` JSON already holds `categories`, `priorityActions`
 * and the raw `checks[]` (see packages/engine/src/pipeline/run-audit.ts) —
 * everything else lives in dedicated columns. This is the read-side mirror of
 * `toAuditScoreFields`, and the two must stay in sync if that shape changes.
 */
function scoreFromRow(row: AuditRow): UfuqScoreResult | null {
  if (row.ufuqScore === null || row.grade === null || !row.scoreBreakdown) return null;

  const breakdown = row.scoreBreakdown as {
    algorithmVersion?: string;
    preciseScore?: number;
    categories?: UfuqScoreResult['categories'];
    priorityActions?: UfuqScoreResult['priorityActions'];
    notApplicableCategories?: UfuqScoreResult['summary']['notApplicableCategories'];
  };
  if (!breakdown.categories) return null;

  return {
    score: row.ufuqScore,
    preciseScore: breakdown.preciseScore ?? row.ufuqScore,
    grade: row.grade as UfuqScoreResult['grade'],
    categories: breakdown.categories,
    priorityActions: breakdown.priorityActions ?? [],
    summary: {
      checksRun: row.checksRun,
      checksPassed: row.checksPassed,
      checksFailed: row.checksRun - row.checksPassed,
      severityCounts: {
        CRITICAL: row.criticalCount,
        ERROR: row.errorCount,
        WARNING: row.warningCount,
        OPPORTUNITY: row.opportunityCount,
      },
      notApplicableCategories: breakdown.notApplicableCategories ?? [],
    },
    algorithmVersion: breakdown.algorithmVersion ?? 'unknown',
  };
}

let catalogCache: Map<string, IssueTypeSeed> | null = null;
async function getCatalogMap(): Promise<Map<string, IssueTypeSeed>> {
  if (!catalogCache) {
    const { ISSUE_TYPES } = await import('@ufuq/catalog');
    catalogCache = new Map(ISSUE_TYPES.map((s) => [s.key, s]));
  }
  return catalogCache;
}

/**
 * Load one audit for the dashboard.
 *
 * Falls back to the mock demo audit — never to an error page — whenever the
 * real path can't produce data: no `DATABASE_URL`, connection failure, or the
 * id simply not existing yet. The fallback reason is always attached so the
 * UI can say so honestly rather than silently substituting a stranger's data
 * for the one the URL asked for.
 */
export async function getAuditOverview(auditId: string, projectId: string): Promise<AuditOverviewViewModel> {
  const catalog = await getCatalogMap();

  if (isDatabaseConfigured()) {
    try {
      const prisma = await getPrisma();
      if (prisma) {
        const row = (await prisma.audit.findUnique({
          where: { id: auditId },
          include: { domain: { select: { hostname: true } } },
        })) as AuditRow | null;

        if (row) {
          return {
            source: 'DATABASE',
            auditId: row.id,
            projectId: row.projectId,
            domain: row.domain?.hostname ?? new URL(row.startUrl).hostname,
            status: row.status as AuditLifecycleStatus,
            startUrl: row.startUrl,
            pagesCrawled: row.pagesCrawled,
            pagesDiscovered: row.pagesDiscovered,
            result: scoreFromRow(row),
            catalog,
            queuedAt: row.queuedAt?.toISOString() ?? null,
            completedAt: row.completedAt?.toISOString() ?? null,
            errorMessage: row.errorMessage,
          };
        }
      }
    } catch (err) {
      // A migration that hasn't run, a Postgres that isn't reachable, a typo
      // in DATABASE_URL — all land here, and all mean the same thing to a
      // user: show them something, and say plainly that it isn't their data.
      console.error('[audit-data] Database lookup failed, falling back to mock:', err instanceof Error ? err.message : err);
      return buildMockOverview(auditId, projectId, catalog, err instanceof Error ? err.message : 'Database query failed');
    }
    return buildMockOverview(auditId, projectId, catalog, `No audit found with id "${auditId}"`);
  }

  return buildMockOverview(auditId, projectId, catalog, 'DATABASE_URL is not configured in this environment');
}

function buildMockOverview(
  auditId: string,
  projectId: string,
  catalog: Map<string, IssueTypeSeed>,
  fallbackReason: string,
): AuditOverviewViewModel {
  const demo = buildDemoAudit();
  return {
    source: 'MOCK',
    fallbackReason,
    auditId,
    projectId,
    domain: demo.domain,
    status: 'COMPLETED',
    startUrl: `https://${demo.domain}/`,
    pagesCrawled: demo.pagesCrawled,
    pagesDiscovered: demo.pagesCrawled,
    result: demo.result,
    catalog,
    queuedAt: null,
    completedAt: new Date().toISOString(),
    errorMessage: null,
  };
}
