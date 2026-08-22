import Link from 'next/link';
import { ScoreGauge } from '@/components/audit/score-gauge';
import { GradeBadge } from '@/components/audit/grade-badge';
import { Panel } from '@/components/ui/panel';
import type { AuditOverviewViewModel } from '@/lib/audit-data';
import { CATEGORY_LABEL, CATEGORY_BLURB, SEVERITY_COLOR } from '@/lib/category-meta';
import { CATEGORY_WEIGHTS, gradeBandFor, type IssueSeverity, type ScoreCategory } from '@ufuq/scoring';

export function OverviewDashboard({ audit }: { audit: AuditOverviewViewModel }) {
  const { result } = audit;

  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <DataSourceBanner audit={audit} />

      {/* ---- Header ---- */}
      <header className="mb-8 flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">UfuqAudit</p>
          <div className="mt-1 flex items-center gap-3">
            <h1 className="text-3xl font-bold tracking-tight">{audit.domain}</h1>
            {result && <GradeBadge score={result.score} size="sm" />}
          </div>
          {result ? (
            <p className="mt-1 text-sm text-[var(--muted)]">
              {audit.pagesCrawled} pages crawled · {result.summary.checksRun} checks run ·{' '}
              {result.summary.checksPassed} passed · scoring v{result.algorithmVersion}
            </p>
          ) : (
            <p className="mt-1 text-sm text-[var(--muted)]">
              {audit.pagesDiscovered > 0 ? `${audit.pagesDiscovered} pages discovered so far` : 'Waiting for the crawl to start'}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs font-medium">
          {result &&
            (Object.keys(SEVERITY_COLOR) as IssueSeverity[]).map((sev) => (
              <span key={sev} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-2.5 py-1">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: SEVERITY_COLOR[sev] }} />
                {result.summary.severityCounts[sev]} {sev.toLowerCase()}
              </span>
            ))}
          <Link
            href={`/projects/${audit.projectId}/settings`}
            className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[var(--muted)] hover:text-[var(--foreground)]"
          >
            Project settings
          </Link>
        </div>
      </header>

      {!result ? (
        <NoScoreYet audit={audit} />
      ) : (
        <>
          {/* ---- Score + categories ---- */}
          <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
            <Panel className="flex flex-col items-center justify-center gap-3 p-6">
              <ScoreGauge score={result.score} />
              <p className="text-center text-xs text-[var(--muted)]">
                Weighted across {6 - result.summary.notApplicableCategories.length} of 6 categories
              </p>
            </Panel>

            <div className="grid gap-3 sm:grid-cols-2">
              {(Object.keys(CATEGORY_WEIGHTS) as ScoreCategory[])
                .sort((a, b) => (result.categories[a].score ?? 101) - (result.categories[b].score ?? 101))
                .map((cat) => {
                  const c = result.categories[cat];
                  const band = c.score === null ? null : gradeBandFor(c.score);
                  return (
                    <Panel key={cat} className="p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h2 className="truncate text-sm font-semibold">{CATEGORY_LABEL[cat]}</h2>
                          <p className="mt-0.5 text-xs text-[var(--muted)]">{CATEGORY_BLURB[cat]}</p>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="text-2xl font-bold leading-none" style={{ color: band?.color ?? 'var(--muted)' }}>
                            {c.score === null ? 'N/A' : Math.round(c.score)}
                          </div>
                          <div className="mt-0.5 text-[10px] font-medium text-[var(--muted)]">
                            {Math.round(CATEGORY_WEIGHTS[cat] * 100)}% weight
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${c.score ?? 0}%`, backgroundColor: band?.color ?? 'transparent' }}
                        />
                      </div>

                      <p className="mt-2 text-[11px] text-[var(--muted)]">
                        {c.applicable ? `${c.checksPassed}/${c.checksRun} checks passed` : 'Not applicable to this site'}
                      </p>
                      {c.capReason && (
                        <p className="mt-1 text-[11px] font-medium" style={{ color: SEVERITY_COLOR.CRITICAL }}>
                          {c.capReason}
                        </p>
                      )}
                    </Panel>
                  );
                })}
            </div>
          </div>

          <FixThisFirst audit={audit} />
        </>
      )}

      <footer className="mt-10 text-xs text-[var(--muted)]">
        {result
          ? `Scores computed by @ufuq/scoring from a ${result.summary.checksRun}-check audit.`
          : 'The score publishes as soon as crawling and analysis finish.'}
      </footer>
    </main>
  );
}

/** Ranked by `pointsRecoverable` — how many Ufuq points fixing it alone recovers. */
function FixThisFirst({ audit }: { audit: AuditOverviewViewModel }) {
  const result = audit.result!;
  const ranked = [...result.priorityActions].sort((a, b) => b.pointsRecoverable - a.pointsRecoverable);

  if (ranked.length === 0) {
    return (
      <section className="mt-8">
        <h2 className="text-lg font-semibold">Fix This First</h2>
        <Panel className="mt-3 p-6 text-center text-sm text-[var(--muted)]">
          No open issues — every applicable check is passing.
        </Panel>
      </section>
    );
  }

  return (
    <section className="mt-8">
      <div className="flex items-baseline justify-between">
        <h2 className="text-lg font-semibold">Fix This First</h2>
        <Link
          href={`/projects/${audit.projectId}/audits/${audit.auditId}/issues`}
          className="text-sm font-medium text-blue-600 hover:text-blue-700"
        >
          View all issues →
        </Link>
      </div>
      <p className="mb-3 text-sm text-[var(--muted)]">
        Sorted by Ufuq points recovered. Each value is exact — computed by re-scoring the audit
        with that one check passing.
      </p>

      <Panel className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="border-b border-[var(--border)] text-xs uppercase tracking-wider text-[var(--muted)]">
            <tr>
              <th className="px-4 py-3 font-medium">#</th>
              <th className="px-4 py-3 font-medium">Issue</th>
              <th className="px-4 py-3 font-medium">Affected</th>
              <th className="px-4 py-3 font-medium">Effort</th>
              <th className="px-4 py-3 text-right font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {ranked.slice(0, 12).map((action, index) => {
              const seed = audit.catalog.get(action.key);
              return (
                <tr key={action.key} className="border-b border-[var(--border)] last:border-0">
                  <td className="px-4 py-3 text-[var(--muted)]">{index + 1}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: SEVERITY_COLOR[action.severity] }}
                        title={action.severity}
                      />
                      <span className="font-medium">{seed?.name ?? action.key}</span>
                    </div>
                    <code className="mt-0.5 block text-[11px] text-[var(--muted)]">{action.key}</code>
                  </td>
                  <td className="px-4 py-3 text-[var(--muted)]">
                    {action.affectedUrls === action.applicableUrls && action.applicableUrls === 1
                      ? 'site-wide'
                      : `${action.affectedUrls} / ${action.applicableUrls} pages`}
                  </td>
                  <td className="px-4 py-3 text-[var(--muted)]">{action.effort}</td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums">+{action.pointsRecoverable.toFixed(2)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>
    </section>
  );
}

function NoScoreYet({ audit }: { audit: AuditOverviewViewModel }) {
  if (audit.status === 'FAILED') {
    return (
      <Panel className="border-red-300/50 bg-red-500/5 p-6">
        <p className="font-semibold text-red-700 dark:text-red-400">This audit failed</p>
        <p className="mt-1 text-sm text-[var(--muted)]">{audit.errorMessage ?? 'No error detail was recorded.'}</p>
      </Panel>
    );
  }
  if (audit.status === 'CANCELED') {
    return (
      <Panel className="p-6 text-sm text-[var(--muted)]">
        This audit was canceled before it produced a score.
      </Panel>
    );
  }
  return (
    <Panel className="flex flex-col items-center gap-2 p-10 text-center">
      <span className="h-3 w-3 animate-pulse rounded-full bg-amber-500" />
      <p className="font-medium">Crawling and analyzing {audit.domain}…</p>
      <p className="text-sm text-[var(--muted)]">The score will appear here as soon as scoring completes.</p>
    </Panel>
  );
}

function DataSourceBanner({ audit }: { audit: AuditOverviewViewModel }) {
  if (audit.source === 'DATABASE') return null;

  return (
    <div className="mb-6 flex flex-wrap items-center gap-2 rounded-xl border border-blue-300/40 bg-blue-500/10 px-4 py-3 text-sm text-blue-900 dark:text-blue-200">
      <span className="rounded-full bg-blue-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
        Sample data
      </span>
      <span>{audit.fallbackReason ?? 'Showing a demo audit.'}</span>
      <Link href="/" className="ml-auto text-xs font-medium underline underline-offset-2">
        Back to overview
      </Link>
    </div>
  );
}
