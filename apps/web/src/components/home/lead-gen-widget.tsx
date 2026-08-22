'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ScoreGauge } from '@/components/audit/score-gauge';
import { runQuickScanAction, unlockFullReportAction } from '@/app/actions/lead-actions';
import type { QuickScanResult } from '@/lib/quick-scan';

type Stage = 'idle' | 'scanning' | 'scanned' | 'error' | 'unlocking';

const TEASED_CHECK_COUNT = 3;
const FULL_CHECK_COUNT = 80; // matches the seed catalog (@ufuq/catalog)

export function LeadGenWidget() {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [stage, setStage] = useState<Stage>('idle');
  const [scan, setScan] = useState<QuickScanResult | null>(null);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const runScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setStage('scanning');
    setError(null);
    const result = await runQuickScanAction(url);
    if (result.fetchError) {
      setError(result.fetchError);
      setStage('error');
      return;
    }
    setScan(result);
    setStage('scanned');
  };

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scan) return;
    setStage('unlocking');
    setError(null);
    const result = await unlockFullReportAction({ email, url: scan.url, quickScore: scan.score });
    if (result.error || !result.auditId) {
      setError(result.error ?? 'Something went wrong. Please try again.');
      setStage('scanned');
      return;
    }
    router.push(`/projects/${result.projectId}/audits/${result.auditId}`);
  };

  if (stage === 'idle' || stage === 'scanning' || stage === 'error') {
    return (
      <div>
        <form onSubmit={runScan} className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <div className="flex-1">
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://yoursite.com"
              required
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-3 text-sm outline-none ring-blue-500/40 focus:ring-2"
            />
            {error && <p className="mt-2 text-sm font-medium text-red-600">{error}</p>}
          </div>
          <button
            type="submit"
            disabled={stage === 'scanning'}
            className="rounded-lg bg-blue-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {stage === 'scanning' ? 'Scanning…' : 'Scan my site free'}
          </button>
        </form>
        <p className="mt-2 text-xs text-[var(--muted)]">
          Runs a real, instant scan of your homepage — no signup for the preview.
        </p>
      </div>
    );
  }

  if (!scan) return null;

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--panel)] p-6 text-left">
      <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
        <ScoreGauge score={scan.score} size={120} />
        <div className="flex-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Quick preview · {scan.domain}</p>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Based on {scan.checks.length} surface-level checks. The full report runs {FULL_CHECK_COUNT}+ checks across
            Technical SEO, Content, Performance, AEO, GEO, and Security.
          </p>
          <ul className="mt-3 space-y-1.5">
            {scan.checks.slice(0, TEASED_CHECK_COUNT).map((c) => (
              <li key={c.label} className="flex items-center gap-2 text-sm">
                <span className={c.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                  {c.passed ? '✓' : '✕'}
                </span>
                <span className="font-medium">{c.label}</span>
                <span className="text-xs text-[var(--muted)]">— {c.detail}</span>
              </li>
            ))}
          </ul>
          {scan.checks.length > TEASED_CHECK_COUNT && (
            <div className="relative mt-2 overflow-hidden rounded-md border border-dashed border-[var(--border)] p-3">
              <div className="pointer-events-none select-none blur-sm">
                {scan.checks.slice(TEASED_CHECK_COUNT).map((c) => (
                  <p key={c.label} className="text-sm">✓ {c.label} — {c.detail}</p>
                ))}
              </div>
              <p className="absolute inset-0 flex items-center justify-center bg-[var(--panel)]/70 text-xs font-semibold text-[var(--muted)]">
                🔒 +{FULL_CHECK_COUNT - TEASED_CHECK_COUNT} more checks in the full report
              </p>
            </div>
          )}
        </div>
      </div>

      <form onSubmit={unlock} className="mt-5 border-t border-[var(--border)] pt-4">
        <p className="text-sm font-semibold">Unlock Full 80+ Issue Report &amp; Action Plan</p>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            required
            className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-4 py-2.5 text-sm outline-none ring-blue-500/40 focus:ring-2"
          />
          <button
            type="submit"
            disabled={stage === 'unlocking'}
            className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {stage === 'unlocking' ? 'Unlocking…' : 'Unlock full report'}
          </button>
        </div>
        {error && <p className="mt-2 text-sm font-medium text-red-600">{error}</p>}
      </form>
    </div>
  );
}
