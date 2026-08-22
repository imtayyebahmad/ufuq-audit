'use client';

import { useEffect } from 'react';
import type { AuditIssueViewModel } from '@/lib/issue-data';
import { CATEGORY_LABEL, SEVERITY_COLOR, SEVERITY_LABEL } from '@/lib/category-meta';
import { FixPanel } from '@/components/issues/fix-panel';

export function IssueDrawer({
  issue,
  domain,
  onClose,
}: {
  issue: AuditIssueViewModel;
  domain: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-xl flex-col overflow-y-auto bg-[var(--background)] p-6 shadow-2xl">
        <button
          onClick={onClose}
          className="absolute right-4 top-4 rounded-md p-1.5 text-[var(--muted)] hover:bg-black/5 dark:hover:bg-white/5"
          aria-label="Close"
        >
          ✕
        </button>

        <div className="flex flex-wrap items-center gap-2 pr-8 text-xs font-medium">
          <span
            className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-2.5 py-1"
          >
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: SEVERITY_COLOR[issue.severity] }} />
            {SEVERITY_LABEL[issue.severity]}
          </span>
          <span className="rounded-full border border-[var(--border)] px-2.5 py-1">{CATEGORY_LABEL[issue.category]}</span>
          <span className="rounded-full border border-[var(--border)] px-2.5 py-1">{issue.effort} effort</span>
          <span className="ml-auto font-semibold text-blue-600">+{issue.pointsRecoverable.toFixed(2)} pts</span>
        </div>

        <h2 className="mt-3 text-xl font-bold tracking-tight">{issue.title}</h2>
        <code className="mt-1 block text-xs text-[var(--muted)]">{issue.key}</code>

        <section className="mt-5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Impact</h3>
          <p className="mt-1 text-sm">{issue.description}</p>
        </section>

        {issue.whyItMatters && (
          <section className="mt-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Why it matters</h3>
            <p className="mt-1 text-sm">{issue.whyItMatters}</p>
          </section>
        )}

        {issue.howToFix && (
          <section className="mt-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">How to fix</h3>
            <p className="mt-1 text-sm">{issue.howToFix}</p>
          </section>
        )}

        {issue.aiPromptKey && (
          <section className="mt-5">
            <FixPanel
              context={{
                issueKey: issue.key,
                aiPromptKey: issue.aiPromptKey,
                title: issue.title,
                description: issue.description,
                howToFix: issue.howToFix,
                domain,
                sampleUrl: issue.sampleUrls[0]?.url,
              }}
            />
          </section>
        )}

        <section className="mt-6">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
            Affected URLs ({issue.affectedUrlCount} of {issue.applicableUrlCount})
          </h3>
          <ul className="mt-2 space-y-2">
            {issue.sampleUrls.map((sample) => (
              <li key={sample.url} className="rounded-md border border-[var(--border)] p-3 text-sm">
                <p className="truncate font-mono text-xs text-blue-600">{sample.url}</p>
                {sample.found && <p className="mt-1 text-xs text-[var(--muted)]">{sample.found}</p>}
                {sample.expected && (
                  <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">Expected: {sample.expected}</p>
                )}
              </li>
            ))}
            {issue.sampleUrls.length === 0 && (
              <li className="text-sm text-[var(--muted)]">No sample URLs recorded for this issue.</li>
            )}
          </ul>
          {issue.affectedUrlCount > issue.sampleUrls.length && (
            <p className="mt-2 text-xs text-[var(--muted)]">
              +{issue.affectedUrlCount - issue.sampleUrls.length} more page(s) affected, not shown.
            </p>
          )}
        </section>
      </aside>
    </div>
  );
}
