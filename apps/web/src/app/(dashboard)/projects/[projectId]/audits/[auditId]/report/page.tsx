import type { Metadata } from 'next';
import { getAuditOverview } from '@/lib/audit-data';
import { getAuditIssues } from '@/lib/issue-data';
import { ReportView } from '@/components/report/report-view';

export const metadata: Metadata = { title: 'Report — UfuqAudit' };
export const dynamic = 'force-dynamic';

export default async function ReportPage({
  params,
}: {
  params: Promise<{ projectId: string; auditId: string }>;
}) {
  const { projectId, auditId } = await params;
  const [audit, { issues }] = await Promise.all([
    getAuditOverview(auditId, projectId),
    getAuditIssues(auditId, projectId),
  ]);

  const topIssues = [...issues].sort((a, b) => b.pointsRecoverable - a.pointsRecoverable).slice(0, 10);

  return <ReportView audit={audit} topIssues={topIssues} />;
}
