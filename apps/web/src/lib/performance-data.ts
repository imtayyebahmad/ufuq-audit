import { buildDemoAudit, DEMO_PERFORMANCE_INPUT } from './demo-audit';
import { getPrisma, isDatabaseConfigured } from './db';

export type VitalStatus = 'GOOD' | 'NEEDS_IMPROVEMENT' | 'POOR' | 'UNKNOWN';

export interface VitalReading {
  metric: 'LCP' | 'INP' | 'CLS' | 'TTFB';
  unit: 'ms' | 'score';
  lab: number | null;
  field: number | null;
  labStatus: VitalStatus;
  fieldStatus: VitalStatus;
}

export interface IndexingRow {
  url: string;
  technicallyIndexable: boolean;
  gscVerdict: string | null;
  /** Technically indexable but GSC disagrees (or vice versa) — worth a human look. */
  mismatch: boolean;
}

export interface PerformanceOverview {
  source: 'DATABASE' | 'MOCK';
  fallbackReason?: string;
  domain: string;
  lighthouseScore: number | null;
  vitals: VitalReading[];
  indexing: IndexingRow[];
}

/** Official Core Web Vitals thresholds (web.dev), good ≤ x ≤ needs-improvement. */
const THRESHOLDS: Record<VitalReading['metric'], { good: number; ni: number }> = {
  LCP: { good: 2500, ni: 4000 },
  INP: { good: 200, ni: 500 },
  CLS: { good: 0.1, ni: 0.25 },
  TTFB: { good: 800, ni: 1800 },
};

function statusFor(metric: VitalReading['metric'], value: number | null): VitalStatus {
  if (value == null) return 'UNKNOWN';
  const t = THRESHOLDS[metric];
  if (value <= t.good) return 'GOOD';
  if (value <= t.ni) return 'NEEDS_IMPROVEMENT';
  return 'POOR';
}

function buildVitals(lab: {
  lcpMs?: number | null; clsScore?: number | null; ttfbMs?: number | null;
}, field: {
  lcpMs?: number | null; inpMs?: number | null; cls?: number | null; ttfbMs?: number | null;
}): VitalReading[] {
  const rows: Array<[VitalReading['metric'], VitalReading['unit'], number | null, number | null]> = [
    ['LCP', 'ms', lab.lcpMs ?? null, field.lcpMs ?? null],
    ['INP', 'ms', null, field.inpMs ?? null], // Lighthouse lab has no INP equivalent (needs real interaction)
    ['CLS', 'score', lab.clsScore ?? null, field.cls ?? null],
    ['TTFB', 'ms', lab.ttfbMs ?? null, field.ttfbMs ?? null],
  ];
  return rows.map(([metric, unit, l, f]) => ({
    metric, unit, lab: l, field: f,
    labStatus: statusFor(metric, l),
    fieldStatus: statusFor(metric, f),
  }));
}

export async function getPerformanceOverview(auditId: string, projectId: string): Promise<PerformanceOverview> {
  if (isDatabaseConfigured()) {
    try {
      const prisma = await getPrisma();
      if (prisma) {
        const audit = await prisma.audit.findUnique({
          where: { id: auditId },
          select: {
            startUrl: true,
            domain: { select: { hostname: true } },
            performance: { where: { source: 'LAB_PSI', pageId: null }, take: 1 },
            pages: { select: { url: true, isIndexable: true }, take: 20 },
            urlInspections: { select: { url: true, verdict: true, coverageState: true } },
          },
        });

        if (audit) {
          const domain = audit.domain?.hostname ?? new URL(audit.startUrl).hostname;
          const metrics = audit.performance[0];
          const inspectionByUrl = new Map(audit.urlInspections.map((i) => [i.url, i.verdict ?? i.coverageState ?? null]));

          return {
            source: 'DATABASE',
            domain,
            lighthouseScore: metrics?.performanceScore ?? null,
            vitals: metrics
              ? buildVitals(
                  { lcpMs: metrics.lcpMs, clsScore: metrics.clsScore, ttfbMs: metrics.ttfbMs },
                  { lcpMs: metrics.fieldLcpMs, inpMs: metrics.fieldInpMs, cls: metrics.fieldCls, ttfbMs: metrics.fieldTtfbMs },
                )
              : buildVitals({}, {}),
            indexing: audit.pages.map((p) => {
              const verdict = inspectionByUrl.get(p.url) ?? null;
              const gscThinksIndexed = verdict === 'PASS' || verdict === 'Submitted and indexed';
              return {
                url: p.url,
                technicallyIndexable: p.isIndexable,
                gscVerdict: verdict,
                mismatch: verdict !== null && p.isIndexable !== gscThinksIndexed,
              };
            }),
          };
        }
      }
    } catch (err) {
      console.error('[performance-data] Database lookup failed, falling back to mock:', err instanceof Error ? err.message : err);
      return buildMockPerformance(err instanceof Error ? err.message : 'Database query failed');
    }
    return buildMockPerformance(`No audit found with id "${auditId}"`);
  }

  return buildMockPerformance('DATABASE_URL is not configured in this environment');
}

function buildMockPerformance(fallbackReason: string): PerformanceOverview {
  const demo = buildDemoAudit();
  const { lab, field, lighthouseScore } = DEMO_PERFORMANCE_INPUT;

  const indexing: IndexingRow[] = [
    { url: `https://${demo.domain}/`, technicallyIndexable: true, gscVerdict: 'PASS', mismatch: false },
    { url: `https://${demo.domain}/about`, technicallyIndexable: true, gscVerdict: 'PASS', mismatch: false },
    // Technically indexable but Google hasn't picked it up — the common, non-noindex case worth flagging.
    { url: `https://${demo.domain}/products/gadget`, technicallyIndexable: true, gscVerdict: 'EXCLUDED', mismatch: true },
    // Marked noindex (tech.indexability.noindex) but GSC still shows a stale PASS from before the tag was added.
    { url: `https://${demo.domain}/products/widget`, technicallyIndexable: false, gscVerdict: 'PASS', mismatch: true },
    { url: `https://${demo.domain}/blog/getting-started`, technicallyIndexable: true, gscVerdict: 'PASS', mismatch: false },
    { url: `https://${demo.domain}/pricing`, technicallyIndexable: true, gscVerdict: null, mismatch: false },
  ];

  return {
    source: 'MOCK',
    fallbackReason,
    domain: demo.domain,
    lighthouseScore,
    vitals: buildVitals(lab, field),
    indexing,
  };
}
