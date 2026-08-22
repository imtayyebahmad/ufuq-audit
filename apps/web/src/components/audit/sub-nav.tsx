'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  { slug: '', label: 'Overview' },
  { slug: 'issues', label: 'Issues' },
  { slug: 'aeo', label: 'AEO' },
  { slug: 'geo', label: 'GEO' },
  { slug: 'performance', label: 'Performance' },
  { slug: 'report', label: 'Report' },
] as const;

export function SubNav({ projectId, auditId }: { projectId: string; auditId: string }) {
  const pathname = usePathname();
  const base = `/projects/${projectId}/audits/${auditId}`;

  return (
    <nav className="no-print border-b border-[var(--border)]">
      <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-6">
        {TABS.map((tab) => {
          const href = tab.slug ? `${base}/${tab.slug}` : base;
          const active = pathname === href;
          return (
            <Link
              key={tab.slug || 'overview'}
              href={href}
              className={`whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium transition ${
                active
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--foreground)]'
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
