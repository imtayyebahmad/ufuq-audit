import Link from 'next/link';

/**
 * Shell for every audit-viewing route. Kept deliberately thin — a top nav bar
 * — since `OverviewDashboard` already owns the full page layout for the audit
 * view itself. This route group exists so future dashboard routes (audit
 * history, settings) share the same chrome without touching the marketing
 * page at `/`, which intentionally lives outside this group.
 */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen">
      <nav className="no-print border-b border-[var(--border)]">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
          <Link href="/" className="text-sm font-bold tracking-tight">
            Ufuq<span className="text-blue-600">Audit</span>
          </Link>
          <Link
            href="/"
            className="text-xs font-medium text-[var(--muted)] hover:text-[var(--foreground)]"
          >
            New audit
          </Link>
        </div>
      </nav>
      {children}
    </div>
  );
}
