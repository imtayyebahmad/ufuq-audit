'use client';

import { useMemo, useState } from 'react';
import type { AuditIssueViewModel } from '@/lib/issue-data';
import { CATEGORY_LABEL, SEVERITY_COLOR, SEVERITY_LABEL } from '@/lib/category-meta';
import { IssueDrawer } from '@/components/issues/issue-drawer';
import type { ScoreCategory, IssueSeverity } from '@ufuq/scoring';

const ALL_CATEGORIES = Object.keys(CATEGORY_LABEL) as ScoreCategory[];
const ALL_SEVERITIES = Object.keys(SEVERITY_LABEL) as IssueSeverity[];

function toggle<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set);
  next.has(value) ? next.delete(value) : next.add(value);
  return next;
}

export function IssueExplorer({ issues, domain }: { issues: AuditIssueViewModel[]; domain: string }) {
  const [categories, setCategories] = useState<Set<ScoreCategory>>(new Set());
  const [severities, setSeverities] = useState<Set<IssueSeverity>>(new Set());
  const [search, setSearch] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return issues.filter((issue) => {
      if (categories.size > 0 && !categories.has(issue.category)) return false;
      if (severities.size > 0 && !severities.has(issue.severity)) return false;
      if (q && !issue.title.toLowerCase().includes(q) && !issue.key.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [issues, categories, severities, search]);

  const selected = selectedKey ? issues.find((i) => i.key === selectedKey) ?? null : null;

  return (
    <div>
      {/* ---- Filters ---- */}
      <div className="flex flex-col gap-3">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search issues by title or key…"
          className="w-full max-w-md rounded-lg border border-[var(--border)] bg-[var(--panel)] px-3 py-2 text-sm outline-none ring-blue-500/40 focus:ring-2"
        />

        <div className="flex flex-wrap gap-1.5">
          {ALL_CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategories((prev) => toggle(prev, cat))}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                categories.has(cat)
                  ? 'border-blue-600 bg-blue-600 text-white'
                  : 'border-[var(--border)] text-[var(--muted)] hover:bg-black/5 dark:hover:bg-white/5'
              }`}
            >
              {CATEGORY_LABEL[cat]}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {ALL_SEVERITIES.map((sev) => (
            <button
              key={sev}
              onClick={() => setSeverities((prev) => toggle(prev, sev))}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
                severities.has(sev)
                  ? 'border-[var(--border)] text-white'
                  : 'border-[var(--border)] text-[var(--muted)] hover:bg-black/5 dark:hover:bg-white/5'
              }`}
              style={severities.has(sev) ? { backgroundColor: SEVERITY_COLOR[sev], borderColor: SEVERITY_COLOR[sev] } : undefined}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: severities.has(sev) ? 'white' : SEVERITY_COLOR[sev] }} />
              {SEVERITY_LABEL[sev]}
            </button>
          ))}
        </div>
      </div>

      <p className="mt-4 text-xs text-[var(--muted)]">
        {filtered.length} of {issues.length} issue{issues.length === 1 ? '' : 's'}
      </p>

      {/* ---- List ---- */}
      <div className="mt-3 divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--panel)]">
        {filtered.length === 0 && (
          <p className="p-6 text-center text-sm text-[var(--muted)]">No issues match these filters.</p>
        )}
        {filtered.map((issue) => (
          <button
            key={issue.key}
            onClick={() => setSelectedKey(issue.key)}
            className="flex w-full items-center gap-3 p-4 text-left transition hover:bg-black/5 dark:hover:bg-white/5"
          >
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: SEVERITY_COLOR[issue.severity] }} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{issue.title}</p>
              <p className="mt-0.5 truncate text-xs text-[var(--muted)]">
                {CATEGORY_LABEL[issue.category]} · {issue.affectedUrlCount}/{issue.applicableUrlCount} pages · {issue.effort} effort
              </p>
            </div>
            <span className="shrink-0 text-sm font-semibold text-blue-600">+{issue.pointsRecoverable.toFixed(2)}</span>
          </button>
        ))}
      </div>

      {selected && <IssueDrawer issue={selected} domain={domain} onClose={() => setSelectedKey(null)} />}
    </div>
  );
}
