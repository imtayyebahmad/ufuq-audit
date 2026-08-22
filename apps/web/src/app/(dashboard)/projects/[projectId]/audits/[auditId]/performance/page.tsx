import type { Metadata } from 'next';
import { getPerformanceOverview } from '@/lib/performance-data';
import { Panel } from '@/components/ui/panel';
import { VitalCard } from '@/components/performance/vital-card';

export const metadata: Metadata = { title: 'Performance — UfuqAudit' };
export const dynamic = 'force-dynamic';

export default async function PerformancePage({
  params,
}: {
  params: Promise<{ projectId: string; auditId: string }>;
}) {
  const { projectId, auditId } = await params;
  const { source, fallbackReason, domain, lighthouseScore, vitals, indexing } = await getPerformanceOverview(auditId, projectId);

  const mismatches = indexing.filter((row) => row.mismatch).length;

  return (
    <main className="mx-auto max-w-4xl px-6 py-10">
      {source === 'MOCK' && (
        <div className="mb-6 flex flex-wrap items-center gap-2 rounded-xl border border-blue-300/40 bg-blue-500/10 px-4 py-3 text-sm text-blue-900 dark:text-blue-200">
          <span className="rounded-full bg-blue-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
            Sample data
          </span>
          <span>{fallbackReason}</span>
        </div>
      )}

      <div className="flex items-baseline justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">Performance &amp; Search Console</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">{domain}</h1>
        </div>
        {lighthouseScore != null && (
          <div className="text-right">
            <p className="text-2xl font-bold tabular-nums">{Math.round(lighthouseScore)}</p>
            <p className="text-[11px] text-[var(--muted)]">Lighthouse performance</p>
          </div>
        )}
      </div>

      <section className="mt-6">
        <h2 className="text-lg font-semibold">Core Web Vitals</h2>
        <p className="mb-3 text-sm text-[var(--muted)]">
          Lab data comes from a synthetic PageSpeed Insights run; field data is real Chrome UX Report traffic. Field data is authoritative when both are present.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {vitals.map((v) => (
            <VitalCard key={v.metric} reading={v} />
          ))}
        </div>
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-semibold">Indexing vs. Crawlability</h2>
        <p className="mb-3 text-sm text-[var(--muted)]">
          {mismatches > 0
            ? `${mismatches} page${mismatches === 1 ? '' : 's'} where what we crawled and what Search Console reports disagree.`
            : 'No disagreements between crawl-time indexability and Search Console.'}
        </p>
        <Panel className="overflow-x-auto">
          <table className="w-full min-w-[600px] text-left text-sm">
            <thead className="border-b border-[var(--border)] text-xs uppercase tracking-wider text-[var(--muted)]">
              <tr>
                <th className="px-4 py-3 font-medium">URL</th>
                <th className="px-4 py-3 font-medium">Technically indexable</th>
                <th className="px-4 py-3 font-medium">GSC verdict</th>
              </tr>
            </thead>
            <tbody>
              {indexing.map((row) => (
                <tr key={row.url} className={`border-b border-[var(--border)] last:border-0 ${row.mismatch ? 'bg-amber-500/5' : ''}`}>
                  <td className="max-w-[280px] truncate px-4 py-3 font-mono text-xs">{row.url}</td>
                  <td className="px-4 py-3">
                    <span className={row.technicallyIndexable ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                      {row.technicallyIndexable ? 'Yes' : 'No — noindex/blocked'}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {row.gscVerdict ?? <span className="text-[var(--muted)]">Not inspected</span>}
                    {row.mismatch && <span className="ml-2 text-xs font-semibold text-amber-600 dark:text-amber-400">⚠ mismatch</span>}
                  </td>
                </tr>
              ))}
              {indexing.length === 0 && (
                <tr>
                  <td colSpan={3} className="p-6 text-center text-sm text-[var(--muted)]">No pages recorded.</td>
                </tr>
              )}
            </tbody>
          </table>
        </Panel>
      </section>
    </main>
  );
}
