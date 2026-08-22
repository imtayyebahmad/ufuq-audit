import { NextResponse } from 'next/server';
import { InvalidAuditInputError, triggerAudit } from '@/lib/trigger-audit';

/**
 * REST entry point for triggering an audit — the API counterpart to
 * app/actions/audit-actions.ts's Server Action. Kept as a thin wrapper around
 * the same `triggerAudit()` so the two never drift: a `fetch()`-based client
 * (or a future external integration) gets identical validation and identical
 * graceful degradation when Redis/bullmq aren't available.
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Request body must be JSON.' }, { status: 400 });
  }

  const startUrl = typeof (body as { startUrl?: unknown })?.startUrl === 'string'
    ? (body as { startUrl: string }).startUrl
    : '';
  const projectId = typeof (body as { projectId?: unknown })?.projectId === 'string'
    ? (body as { projectId: string }).projectId
    : undefined;
  const domainId = typeof (body as { domainId?: unknown })?.domainId === 'string'
    ? (body as { domainId: string }).domainId
    : undefined;

  try {
    const result = await triggerAudit({ startUrl, projectId, domainId });
    return NextResponse.json(result, { status: result.queued ? 202 : 200 });
  } catch (err) {
    if (err instanceof InvalidAuditInputError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: 'Failed to trigger audit.' }, { status: 500 });
  }
}
