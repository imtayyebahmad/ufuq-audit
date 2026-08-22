'use client';

import { useState } from 'react';
import { generateApiKeyAction } from '@/app/actions/settings-actions';
import type { ApiKeyRow } from '@/lib/project-settings';

export function ApiKeysPanel({ projectId, apiKeys }: { projectId: string; apiKeys: ApiKeyRow[] }) {
  const [generating, setGenerating] = useState(false);
  const [justGenerated, setJustGenerated] = useState<{ rawKey: string; persisted: boolean; message: string } | null>(null);
  const [copyLabel, setCopyLabel] = useState('Copy');

  const generate = async () => {
    setGenerating(true);
    const result = await generateApiKeyAction(projectId);
    setJustGenerated(result);
    setCopyLabel('Copy');
    setGenerating(false);
  };

  const copy = async () => {
    if (!justGenerated) return;
    try {
      await navigator.clipboard.writeText(justGenerated.rawKey);
      setCopyLabel('Copied!');
    } catch {
      setCopyLabel('Copy failed');
    }
    setTimeout(() => setCopyLabel('Copy'), 1500);
  };

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--panel)] p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">API keys</h2>
        <button
          onClick={generate}
          disabled={generating}
          className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-semibold transition hover:bg-black/5 disabled:opacity-60 dark:hover:bg-white/5"
        >
          {generating ? 'Generating…' : 'Generate new key'}
        </button>
      </div>

      {justGenerated && (
        <div className="mt-3 rounded-md border border-amber-300/40 bg-amber-500/10 p-3">
          <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">{justGenerated.message}</p>
          <div className="mt-2 flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded bg-black/5 px-2 py-1.5 text-xs dark:bg-white/10">{justGenerated.rawKey}</code>
            <button onClick={copy} className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold">
              {copyLabel}
            </button>
          </div>
        </div>
      )}

      <div className="mt-3 divide-y divide-[var(--border)]">
        {apiKeys.length === 0 && !justGenerated && (
          <p className="py-3 text-sm text-[var(--muted)]">No API keys yet.</p>
        )}
        {apiKeys.map((k) => (
          <div key={k.id} className="flex items-center justify-between py-2 text-sm">
            <div>
              <p className="font-medium">{k.name}</p>
              <code className="text-xs text-[var(--muted)]">{k.prefix}…</code>
            </div>
            <span className="text-xs text-[var(--muted)]">
              {k.revokedAt ? 'Revoked' : k.lastUsedAt ? `Last used ${new Date(k.lastUsedAt).toLocaleDateString()}` : 'Never used'}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
