import { NextResponse } from 'next/server';
import { getAuditOverview } from '@/lib/audit-data';

/**
 * Polling endpoint backing `LiveStatusBanner` (components/audit/live-status-banner.tsx).
 * Returns a small, JSON-safe status projection rather than the full
 * `AuditOverviewViewModel` — that view model carries a `Map` (the issue
 * catalog) and the full score breakdown, neither of which the client-side
 * poller needs; it only needs to know when to stop polling and refresh.
 */
export async function GET(request: Request, { params }: { params: Promise<{ auditId: string }> }) {
  const { auditId } = await params;
  const projectId = new URL(request.url).searchParams.get('projectId') ?? 'adhoc';
  const audit = await getAuditOverview(auditId, projectId);

  return NextResponse.json(
    {
      auditId: audit.auditId,
      status: audit.status,
      pagesCrawled: audit.pagesCrawled,
      pagesDiscovered: audit.pagesDiscovered,
      hasResult: audit.result !== null,
      errorMessage: audit.errorMessage,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
