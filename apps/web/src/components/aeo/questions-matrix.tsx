'use client';

import { useState } from 'react';
import type { QuestionMatrixRow } from '@/lib/aeo-data';
import { FixPanel } from '@/components/issues/fix-panel';

/**
 * "Questions Your Site Should Answer" — each uncovered question can expand
 * into the same AI Fix Generator built for the Issue Explorer (Step 2),
 * reusing its Generate/Preview/Code/Copy flow instead of a second one.
 */
export function QuestionsMatrix({ questions, domain }: { questions: QuestionMatrixRow[]; domain: string }) {
  const [expanded, setExpanded] = useState<number | null>(null);

  return (
    <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--panel)]">
      {questions.map((q, i) => (
        <div key={q.question} className="p-4">
          <div className="flex items-start gap-3">
            <span
              className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                q.covered ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
              }`}
            >
              {q.covered ? 'Covered' : 'Gap'}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{q.question}</p>
              {q.covered && q.pageUrl && (
                <a href={q.pageUrl} target="_blank" rel="noreferrer" className="mt-0.5 block truncate text-xs text-blue-600 hover:underline">
                  {q.pageUrl}
                </a>
              )}
              {!q.covered && q.gapNote && <p className="mt-0.5 text-xs text-[var(--muted)]">{q.gapNote}</p>}
            </div>
            {!q.covered && (
              <button
                onClick={() => setExpanded(expanded === i ? null : i)}
                className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1 text-xs font-semibold transition hover:bg-black/5 dark:hover:bg-white/5"
              >
                {expanded === i ? 'Hide' : 'Suggest answer'}
              </button>
            )}
          </div>

          {expanded === i && (
            <div className="mt-3">
              <FixPanel
                context={{
                  issueKey: `aeo.question.${i}`,
                  aiPromptKey: 'aeo.direct-answer',
                  title: q.question,
                  description: q.gapNote ?? 'No extractable direct answer exists for this question yet.',
                  howToFix: 'Write a 40-60 word paragraph that answers the question completely on its own.',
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
