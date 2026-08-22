'use client';

import { useState } from 'react';
import type { EntityChecklistItem } from '@/lib/geo-data';
import { FixPanel } from '@/components/issues/fix-panel';

export function EntityChecklist({ items, domain }: { items: EntityChecklistItem[]; domain: string }) {
  const [expanded, setExpanded] = useState<number | null>(null);

  return (
    <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--panel)]">
      {items.map((item, i) => (
        <div key={item.label} className="p-4">
          <div className="flex items-start gap-3">
            <span
              className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                item.passed ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-red-500/15 text-red-600 dark:text-red-400'
              }`}
            >
              {item.passed ? 'Pass' : 'Fail'}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{item.label}</p>
              {!item.passed && <p className="mt-0.5 text-xs text-[var(--muted)]">{item.recommendation}</p>}
            </div>
            {!item.passed && item.aiPromptKey && (
              <button
                onClick={() => setExpanded(expanded === i ? null : i)}
                className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1 text-xs font-semibold transition hover:bg-black/5 dark:hover:bg-white/5"
              >
                {expanded === i ? 'Hide' : 'Generate fix'}
              </button>
            )}
          </div>

          {expanded === i && item.aiPromptKey && (
            <div className="mt-3">
              <FixPanel
                context={{
                  issueKey: `geo.checklist.${i}`,
                  aiPromptKey: item.aiPromptKey,
                  title: item.label,
                  description: `${item.label} is missing.`,
                  howToFix: item.recommendation,
                  domain,
                }}
              />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
