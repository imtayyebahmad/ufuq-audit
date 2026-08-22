'use client';

import { useRef, useState } from 'react';
import { generateFixAction } from '@/app/actions/fix-actions';
import type { FixContext } from '@/lib/ai-fix';

type Status = 'idle' | 'loading' | 'streaming' | 'done' | 'error';

const REVEAL_CHARS_PER_TICK = 4;
const REVEAL_INTERVAL_MS = 12;

/**
 * One-Click AI Fix Generator.
 *
 * The Server Action returns the complete fix in one round trip — there is no
 * real token stream here. "Streaming" is a simulated character-by-character
 * reveal of that already-complete string, purely a UI affordance so
 * generating a fix doesn't feel like a frozen button. It is never presented
 * as a live model stream; the note under the panel says so once real
 * provider streaming exists to compare against.
 */
export function FixPanel({ context }: { context: FixContext }) {
  const [status, setStatus] = useState<Status>('idle');
  const [full, setFull] = useState('');
  const [revealed, setRevealed] = useState('');
  const [meta, setMeta] = useState<{ source: 'AI' | 'MOCK'; model?: string; note?: string } | null>(null);
  const [copyLabel, setCopyLabel] = useState('Copy fix');
  const [view, setView] = useState<'preview' | 'code'>('preview');
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopReveal = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  };

  const generate = async () => {
    stopReveal();
    setStatus('loading');
    setRevealed('');
    setCopyLabel('Copy fix');

    let result;
    try {
      result = await generateFixAction(context);
    } catch {
      setStatus('error');
      return;
    }

    setFull(result.content);
    setMeta({ source: result.source, model: result.model, note: result.note });
    setStatus('streaming');

    let i = 0;
    timerRef.current = setInterval(() => {
      i += REVEAL_CHARS_PER_TICK;
      setRevealed(result.content.slice(0, i));
      if (i >= result.content.length) {
        stopReveal();
        setStatus('done');
      }
    }, REVEAL_INTERVAL_MS);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(full);
      setCopyLabel('Copied!');
    } catch {
      setCopyLabel('Copy failed');
    }
    setTimeout(() => setCopyLabel('Copy fix'), 1500);
  };

  const shown = status === 'streaming' ? revealed : full;

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--panel)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">AI Fix Generator</h3>
        <div className="flex items-center gap-2">
          {(status === 'done' || status === 'streaming') && (
            <div className="flex overflow-hidden rounded-md border border-[var(--border)] text-xs">
              <button
                onClick={() => setView('preview')}
                className={`px-2.5 py-1 ${view === 'preview' ? 'bg-blue-600 text-white' : 'text-[var(--muted)]'}`}
              >
                Preview
              </button>
              <button
                onClick={() => setView('code')}
                className={`px-2.5 py-1 ${view === 'code' ? 'bg-blue-600 text-white' : 'text-[var(--muted)]'}`}
              >
                Code
              </button>
            </div>
          )}
          <button
            onClick={generate}
            disabled={status === 'loading' || status === 'streaming'}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {status === 'idle' && 'Generate fix'}
            {status === 'loading' && 'Generating…'}
            {status === 'streaming' && 'Generating…'}
            {(status === 'done' || status === 'error') && 'Regenerate'}
          </button>
          {status === 'done' && (
            <button
              onClick={copy}
              className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-semibold transition hover:bg-black/5 dark:hover:bg-white/5"
            >
              {copyLabel}
            </button>
          )}
        </div>
      </div>

      {status === 'error' && (
        <p className="mt-3 text-sm font-medium text-red-600">Could not generate a fix. Try again.</p>
      )}

      {shown && (
        <div className="mt-3">
          {view === 'code' ? (
            <pre className="overflow-x-auto rounded-md bg-slate-950 p-3 text-xs text-slate-100">
              <code>{shown}</code>
              {status === 'streaming' && <span className="animate-pulse">▍</span>}
            </pre>
          ) : (
            <p className="whitespace-pre-wrap rounded-md bg-black/5 p-3 text-sm dark:bg-white/5">
              {shown}
              {status === 'streaming' && <span className="animate-pulse">▍</span>}
            </p>
          )}
          {meta && status === 'done' && (
            <p className="mt-2 text-[11px] text-[var(--muted)]">
              {meta.source === 'AI' ? `Generated by ${meta.model}.` : meta.note}
              {meta.source === 'MOCK' && ' Simulated reveal above — not a live model stream.'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
