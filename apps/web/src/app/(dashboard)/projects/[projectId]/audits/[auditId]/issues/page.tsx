import type { Metadata } from 'next';
import Link from 'next/link';
import { getAuditIssues } from '@/lib/issue-data';
import { IssueExplorer } from '@/components/issues/issue-explorer';

export const metadata: Metadata = { title: 'Issues — UfuqAudit' };
export const dynamic = 'force-dynamic';

export default async function IssuesPage({
  params,
}: {
  params: Promise<{ projectId: string; auditId: string }>;
}) {
  const { projectId, auditId } = await params;
  const { source, fallbackReason, domain, issues } = await getAuditIssues(auditId, projectId);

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

      <div className="mb-6 flex items-baseline justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">Issue Explorer</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">{domain}</h1>
        </div>
        <Link
          href={`/projects/${projectId}/audits/${auditId}`}
          className="text-sm font-medium text-blue-600 hover:text-blue-700"
        >
          ← Back to overview
        </Link>
      </div>

      <IssueExplorer issues={issues} domain={domain} />
    </main>
  );
}
