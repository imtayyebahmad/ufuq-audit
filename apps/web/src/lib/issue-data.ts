import type { EffortLevel, IssueSeverity, ScoreCategory } from '@ufuq/scoring';
import { getPrisma, isDatabaseConfigured } from './db';
import { buildDemoAudit } from './demo-audit';

/** One affected URL plus the specific evidence found there. */
export interface AffectedUrlSample {
  url: string;
  found: string | null;
  expected: string | null;
}

/**
 * One row of the Issue Explorer / detail drawer — a flattened join of
 * `AuditIssue` + its `IssueType` (+ a handful of `AuditIssuePage` samples),
 * or the mock-catalog equivalent. Same shape either way, same principle as
 * `AuditOverviewViewModel` in audit-data.ts.
 */
export interface AuditIssueViewModel {
  /** AuditIssue.id in the DB; the IssueType key in mock mode. Stable within one audit. */
  id: string;
  key: string;
  title: string;
  category: ScoreCategory;
  severity: IssueSeverity;
  effort: EffortLevel;
  description: string;
  whyItMatters: string;
  howToFix: string;
  pointsRecoverable: number;
  applicableUrlCount: number;
  affectedUrlCount: number;
  sampleUrls: AffectedUrlSample[];
  /** Prompt template id for the AI fix layer. Null = no AI fix defined for this check. */
  aiPromptKey: string | null;
}

export interface AuditIssuesResult {
  source: 'DATABASE' | 'MOCK';
  fallbackReason?: string;
  domain: string;
  issues: AuditIssueViewModel[];
}

/** Deterministic pseudo-path picker so mock sample URLs look varied but are stable across renders. */
const MOCK_PATH_POOL = [
  '/', '/about', '/pricing', '/contact', '/faq',
  '/products/widget', '/products/gadget', '/products/doohickey',
  '/blog/getting-started', '/blog/best-practices', '/category/tools',
];
function hashKey(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
function mockSampleUrls(domain: string, key: string, count: number, description: string, howToFix: string): AffectedUrlSample[] {
  const start = hashKey(key) % MOCK_PATH_POOL.length;
  return Array.from({ length: Math.min(count, 8) }, (_, i) => ({
    url: `https://${domain}${MOCK_PATH_POOL[(start + i) % MOCK_PATH_POOL.length]}`,
    found: `Fails this check: ${description}`,
    expected: howToFix,
  }));
}

/**
 * Load every open issue for an audit, ranked the same way as the "Fix This
 * First" plan. Falls back to the mock demo catalog on the same terms as
 * `getAuditOverview` in audit-data.ts: no live substitution without saying so.
 */
export async function getAuditIssues(auditId: string, projectId: string): Promise<AuditIssuesResult> {
  if (isDatabaseConfigured()) {
    try {
      const prisma = await getPrisma();
      if (prisma) {
        const audit = await prisma.audit.findUnique({
          where: { id: auditId },
          select: { domain: { select: { hostname: true } }, startUrl: true },
        });
        if (audit) {
          const rows = await prisma.auditIssue.findMany({
            where: { auditId },
            orderBy: [{ priorityRank: 'asc' }, { pointsRecoverable: 'desc' }],
            include: {
              issueType: { select: { aiPromptKey: true } },
              pages: { take: 5, include: { page: { select: { url: true } } } },
            },
          });

          return {
            source: 'DATABASE',
            domain: audit.domain?.hostname ?? new URL(audit.startUrl).hostname,
            issues: rows.map((row): AuditIssueViewModel => ({
              id: row.id,
              key: row.issueTypeKey,
              title: row.title,
              category: row.scoreCategory as ScoreCategory,
              severity: row.severity as IssueSeverity,
              effort: 'MEDIUM' as EffortLevel, // AuditIssue doesn't persist effort directly; see IssueType.effort if this needs to be exact.
              description: row.description,
              whyItMatters: row.impact ?? '',
              howToFix: row.howToFix ?? '',
              pointsRecoverable: row.pointsRecoverable,
              applicableUrlCount: row.applicableUrlCount,
              affectedUrlCount: row.affectedUrlCount,
              sampleUrls: row.pages.map((p) => {
                const ev = p.evidence as { found?: string; expected?: string } | null;
                return { url: p.page.url, found: ev?.found ?? null, expected: ev?.expected ?? null };
              }),
              aiPromptKey: row.issueType?.aiPromptKey ?? null,
            })),
          };
        }
      }
    } catch (err) {
      console.error('[issue-data] Database lookup failed, falling back to mock:', err instanceof Error ? err.message : err);
      return buildMockIssues(err instanceof Error ? err.message : 'Database query failed');
    }
    return buildMockIssues(`No audit found with id "${auditId}"`);
  }

  return buildMockIssues('DATABASE_URL is not configured in this environment');
}

function buildMockIssues(fallbackReason: string): AuditIssuesResult {
  const demo = buildDemoAudit();

  const issues: AuditIssueViewModel[] = demo.result.priorityActions.map((action) => {
    const seed = demo.catalog.get(action.key);
    return {
      id: action.key,
      key: action.key,
      title: seed?.name ?? action.key,
      category: action.category,
      severity: action.severity,
      effort: action.effort,
      description: seed?.description ?? '',
      whyItMatters: seed?.whyItMatters ?? '',
      howToFix: seed?.howToFix ?? '',
      pointsRecoverable: action.pointsRecoverable,
      applicableUrlCount: action.applicableUrls,
      affectedUrlCount: action.affectedUrls,
      sampleUrls: mockSampleUrls(demo.domain, action.key, action.affectedUrls, seed?.description ?? '', seed?.howToFix ?? ''),
      aiPromptKey: seed?.aiPromptKey ?? null,
    };
  });

  return { source: 'MOCK', fallbackReason, domain: demo.domain, issues };
}
