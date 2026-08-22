'use client';

import { useState } from 'react';
import type { AuditOverviewViewModel } from '@/lib/audit-data';
import type { AuditIssueViewModel } from '@/lib/issue-data';
import { CATEGORY_LABEL, SEVERITY_COLOR } from '@/lib/category-meta';
import { GradeBadge } from '@/components/audit/grade-badge';
import { CATEGORY_WEIGHTS, gradeBandFor, type ScoreCategory } from '@ufuq/scoring';

interface Branding {
  agencyName: string;
  clientName: string;
  primaryColor: string;
  logoUrl: string;
}

const DEFAULT_BRANDING: Branding = {
  agencyName: 'Your Agency',
  clientName: '',
  primaryColor: '#2563EB',
  logoUrl: '',
};

/**
 * White-label print report. The branding form above the document is
 * screen-only (`no-print`); `window.print()` renders just the document,
 * styled by the `@media print` rules in globals.css. There's no persistence
 * here — branding is per-session only; wiring it to `WhiteLabelReport` so an
 * agency's branding survives a reload is a follow-up, not done in this pass.
 */
export function ReportView({ audit, topIssues }: { audit: AuditOverviewViewModel; topIssues: AuditIssueViewModel[] }) {
  const [branding, setBranding] = useState<Branding>(DEFAULT_BRANDING);
  const result = audit.result;

  return (
    <div>
      <div className="no-print mx-auto max-w-3xl px-6 pt-8">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--panel)] p-4">
          <h2 className="text-sm font-semibold">Report branding</h2>
          <p className="mt-0.5 text-xs text-[var(--muted)]">Customize before printing — applies only to this view.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium">
              Agency name
              <input
                value={branding.agencyName}
                onChange={(e) => setBranding((b) => ({ ...b, agencyName: e.target.value }))}
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium">
              Client name
              <input
                value={branding.clientName}
                onChange={(e) => setBranding((b) => ({ ...b, clientName: e.target.value }))}
                placeholder={audit.domain}
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium">
              Primary brand color
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="color"
                  value={branding.primaryColor}
                  onChange={(e) => setBranding((b) => ({ ...b, primaryColor: e.target.value }))}
                  className="h-8 w-10 rounded border border-[var(--border)] bg-transparent"
                />
                <input
                  value={branding.primaryColor}
                  onChange={(e) => setBranding((b) => ({ ...b, primaryColor: e.target.value }))}
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-sm"
                />
              </div>
            </label>
            <label className="text-xs font-medium">
              Logo URL
              <input
                value={branding.logoUrl}
                onChange={(e) => setBranding((b) => ({ ...b, logoUrl: e.target.value }))}
                placeholder="https://youragency.com/logo.png"
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-sm"
              />
            </label>
          </div>
          <button
            onClick={() => window.print()}
            className="mt-4 rounded-lg px-5 py-2.5 text-sm font-semibold text-white transition"
            style={{ backgroundColor: branding.primaryColor }}
          >
            Download PDF / Print Report
          </button>
          <p className="mt-2 text-xs text-[var(--muted)]">
            Uses your browser's print dialog — choose "Save as PDF" as the destination to export a file.
          </p>
        </div>
      </div>

      {/* ---- Printable document ---- */}
      <article className="mx-auto max-w-3xl bg-white px-8 py-10 text-slate-900 print:max-w-none">
        <header className="flex items-center justify-between border-b-4 pb-4" style={{ borderColor: branding.primaryColor }}>
          <div className="flex items-center gap-3">
            {branding.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- arbitrary user-provided URL, not a local asset
              <img src={branding.logoUrl} alt="" className="h-10 w-10 rounded object-contain" />
            )}
            <div>
              <p className="text-lg font-bold">{branding.agencyName}</p>
              <p className="text-xs text-slate-500">Website Audit Report</p>
            </div>
          </div>
          <div className="text-right text-xs text-slate-500">
            <p>{new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}</p>
            <p className="mt-0.5 font-medium text-slate-700">Prepared for: {branding.clientName || audit.domain}</p>
          </div>
        </header>

        {!result ? (
          <p className="mt-8 text-sm text-slate-600">This audit has no score yet — the report will populate once scoring completes.</p>
        ) : (
          <>
            <section className="mt-8 flex items-center gap-6">
              <div
                className="flex h-24 w-24 shrink-0 items-center justify-center rounded-full text-3xl font-bold text-white"
                style={{ backgroundColor: branding.primaryColor }}
              >
                {result.score}
              </div>
              <div>
                <h1 className="text-xl font-bold">{audit.domain}</h1>
                <div className="mt-1"><GradeBadge score={result.score} /></div>
                <p className="mt-1 text-xs text-slate-500">
                  {audit.pagesCrawled} pages crawled · {result.summary.checksRun} checks run · {result.summary.checksPassed} passed
                </p>
              </div>
            </section>

            <section className="mt-8 break-inside-avoid">
              <h2 className="text-sm font-bold uppercase tracking-wide text-slate-500">Category Breakdown</h2>
              <div className="mt-3 grid grid-cols-2 gap-3">
                {(Object.keys(CATEGORY_WEIGHTS) as ScoreCategory[]).map((cat) => {
                  const c = result.categories[cat];
                  const band = c.score === null ? null : gradeBandFor(c.score);
                  return (
                    <div key={cat} className="rounded-lg border border-slate-200 p-3">
                      <p className="text-xs font-semibold">{CATEGORY_LABEL[cat]}</p>
                      <p className="text-xl font-bold" style={{ color: band?.color ?? '#94A3B8' }}>
                        {c.score === null ? 'N/A' : Math.round(c.score)}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="mt-8 break-inside-avoid">
              <h2 className="text-sm font-bold uppercase tracking-wide text-slate-500">Priority Action Plan</h2>
              <table className="mt-3 w-full text-left text-xs">
                <thead className="border-b border-slate-300 text-[10px] uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-2">#</th>
                    <th className="py-2 pr-2">Issue</th>
                    <th className="py-2 pr-2">Affected</th>
                    <th className="py-2 text-right">Points</th>
                  </tr>
                </thead>
                <tbody>
                  {topIssues.map((issue, i) => (
                    <tr key={issue.key} className="border-b border-slate-100">
                      <td className="py-2 pr-2 text-slate-400">{i + 1}</td>
                      <td className="py-2 pr-2">
                        <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ backgroundColor: SEVERITY_COLOR[issue.severity] }} />
                        {issue.title}
                      </td>
                      <td className="py-2 pr-2 text-slate-500">{issue.affectedUrlCount}/{issue.applicableUrlCount} pages</td>
                      <td className="py-2 text-right font-semibold">+{issue.pointsRecoverable.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}

        <footer className="mt-10 border-t border-slate-200 pt-3 text-[10px] text-slate-400">
          Generated by UfuqAudit for {branding.agencyName}.
        </footer>
      </article>
    </div>
  );
}
