import type { Metadata } from 'next';
import { getAeoOverview } from '@/lib/aeo-data';
import { ScoreGauge } from '@/components/audit/score-gauge';
import { GradeBadge } from '@/components/audit/grade-badge';
import { Panel } from '@/components/ui/panel';
import { MetricBar } from '@/components/ui/metric-bar';
import { QuestionsMatrix } from '@/components/aeo/questions-matrix';

export const metadata: Metadata = { title: 'AEO — UfuqAudit' };
export const dynamic = 'force-dynamic';

export default async function AeoPage({
  params,
}: {
  params: Promise<{ projectId: string; auditId: string }>;
}) {
  const { projectId, auditId } = await params;
  const { source, fallbackReason, domain, score, subScores, questions } = await getAeoOverview(auditId, projectId);

  const covered = questions.filter((q) => q.covered).length;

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

      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">Answer Engine Optimization</p>
      <div className="mt-1 flex items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight">{domain}</h1>
        <GradeBadge score={score} size="sm" />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[240px_1fr]">
        <Panel className="flex flex-col items-center justify-center p-6">
          <ScoreGauge score={Math.round(score)} size={160} />
        </Panel>

        <Panel className="flex flex-col justify-center gap-4 p-5">
          <MetricBar label="Answer Readiness" value={subScores.answerReadiness} />
          <MetricBar label="Question Coverage" value={subScores.questionCoverage} />
          <MetricBar label="Entity Clarity" value={subScores.entityClarity} />
          <MetricBar label="Citation Readiness" value={subScores.citationReadiness} />
        </Panel>
      </div>

      <section className="mt-8">
        <h2 className="text-lg font-semibold">Questions Your Site Should Answer</h2>
        <p className="mb-3 text-sm text-[var(--muted)]">
          {covered} of {questions.length} covered with a directly extractable answer. Each gap can generate a
          drop-in answer paragraph.
        </p>
        <QuestionsMatrix questions={questions} domain={domain} />
      </section>
    </main>
  );
}
