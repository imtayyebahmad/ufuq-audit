'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AuditLifecycleStatus } from '@/lib/audit-data';

const STATUS_COPY: Record<AuditLifecycleStatus, string> = {
  QUEUED: 'Queued — waiting for a worker to pick this up',
  CRAWLING: 'Crawling the site',
  ANALYZING: 'Extracting content and running checks',
  SCORING: 'Computing the Ufuq Score',
  ENRICHING: 'Score published — refining with PageSpeed and Search Console data',
  COMPLETED: 'Complete',
  FAILED: 'Failed',
  CANCELED: 'Canceled',
};

const POLL_INTERVAL_MS = 3000;
const TERMINAL: readonly AuditLifecycleStatus[] = ['COMPLETED', 'FAILED', 'CANCELED'];

/**
 * Polls `GET /api/audits/[auditId]` while an audit is still in flight and
 * refreshes the server-rendered page the moment it settles.
 *
 * Renders nothing once the audit reaches a terminal state — the server
 * component's own render is the source of truth then. This only exists to
 * bridge the gap between "the crawl is still running" and "the page you're
 * looking at is server-rendered and won't update itself."
 */
export function LiveStatusBanner({
  auditId,
  projectId,
  initialStatus,
}: {
  auditId: string;
  projectId: string;
  initialStatus: AuditLifecycleStatus;
}) {
  const router = useRouter();
  const [status, setStatus] = useState(initialStatus);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (TERMINAL.includes(initialStatus)) return;

    let cancelled = false;

    const poll = async () => {
      try {
        const res = await fetch(`/api/audits/${encodeURIComponent(auditId)}?projectId=${encodeURIComponent(projectId)}`, {
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const data = (await res.json()) as { status: AuditLifecycleStatus };
        if (cancelled) return;

        setStatus(data.status);
        setError(null);

        if (TERMINAL.includes(data.status)) {
          router.refresh();
          return; // stop polling — the server render takes over
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Poll failed');
      }
      if (!cancelled) timerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
    };

    timerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- auditId/projectId are stable per page
  }, [auditId, projectId, initialStatus, router]);

  if (TERMINAL.includes(status)) return null;

  return (
    <div className="mb-6 flex items-center gap-3 rounded-xl border border-amber-300/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
      <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-500" />
      <span className="font-medium">{STATUS_COPY[status]}</span>
      <span className="text-amber-700/70 dark:text-amber-300/70">— checking again every {POLL_INTERVAL_MS / 1000}s</span>
      {error && <span className="ml-auto text-xs text-red-600">poll error: {error}</span>}
    </div>
  );
}
