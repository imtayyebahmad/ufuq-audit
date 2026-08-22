import type { Metadata } from 'next';
import { getGeoOverview } from '@/lib/geo-data';
import { ScoreGauge } from '@/components/audit/score-gauge';
import { GradeBadge } from '@/components/audit/grade-badge';
import { Panel } from '@/components/ui/panel';
import { EntityChecklist } from '@/components/geo/entity-checklist';

export const metadata: Metadata = { title: 'GEO — UfuqAudit' };
export const dynamic = 'force-dynamic';

export default async function GeoPage({
  params,
}: {
  params: Promise<{ projectId: string; auditId: string }>;
}) {
  const { projectId, auditId } = await params;
  const { source, fallbackReason, domain, score, bots, checklist } = await getGeoOverview(auditId, projectId);

  const blockedCount = bots.filter((b) => b.allowed === false).length;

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

      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">GEO / AI Visibility</p>
      <div className="mt-1 flex items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight">{domain}</h1>
        <GradeBadge score={score} size="sm" />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[240px_1fr]">
        <Panel className="flex flex-col items-center justify-center p-6">
          <ScoreGauge score={Math.round(score)} size={160} />
        </Panel>

        <Panel className="p-5">
          <h2 className="text-sm font-semibold">AI Crawler Access</h2>
          <p className="mt-0.5 text-xs text-[var(--muted)]">
            {blockedCount > 0
              ? `${blockedCount} AI crawler${blockedCount === 1 ? ' is' : 's are'} blocked by robots.txt.`
              : 'No AI crawlers are blocked by robots.txt.'}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            {bots.map((bot) => (
              <div key={bot.agent} className="flex items-center gap-1.5 text-xs">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor: bot.allowed === true ? '#10B981' : bot.allowed === false ? '#DC2626' : '#94A3B8',
                  }}
                />
                <span className="truncate font-medium">{bot.agent}</span>
                <span className="ml-auto shrink-0 text-[var(--muted)]">
                  {bot.allowed === true ? 'Allowed' : bot.allowed === false ? 'Blocked' : '—'}
                </span>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      <section className="mt-8">
        <h2 className="text-lg font-semibold">Entity &amp; Citation Readiness</h2>
        <p className="mb-3 text-sm text-[var(--muted)]">
          Signals that let an AI system resolve, trust, and cite this site as a source.
        </p>
        <EntityChecklist items={checklist} domain={domain} />
      </section>
    </main>
  );
}
