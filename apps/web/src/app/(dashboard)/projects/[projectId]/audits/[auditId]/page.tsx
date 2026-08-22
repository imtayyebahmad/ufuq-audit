import type { Metadata } from 'next';
import { getAuditOverview, IN_PROGRESS_STATUSES } from '@/lib/audit-data';
import { OverviewDashboard } from '@/components/audit/overview-dashboard';
import { LiveStatusBanner } from '@/components/audit/live-status-banner';

export const metadata: Metadata = { title: 'Audit — UfuqAudit' };

// Always hits the loader fresh: an in-progress audit's status changes on
// every poll, and a completed one is cheap to look up once. Static caching
// here would show a stale QUEUED/CRAWLING state forever.
export const dynamic = 'force-dynamic';

export default async function AuditPage({
  params,
}: {
  // Next.js 15: route params are async for pages and route handlers alike.
  params: Promise<{ projectId: string; auditId: string }>;
}) {
  const { projectId, auditId } = await params;
  const audit = await getAuditOverview(auditId, projectId);

  return (
    <>
      {IN_PROGRESS_STATUSES.includes(audit.status) && (
        <div className="mx-auto max-w-6xl px-6 pt-6">
          <LiveStatusBanner
            auditId={audit.auditId}
            projectId={audit.projectId}
            initialStatus={audit.status}
          />
        </div>
      )}
      <OverviewDashboard audit={audit} />
    </>
  );
}
