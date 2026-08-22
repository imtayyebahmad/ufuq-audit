import Link from 'next/link';
import { LeadGenWidget } from '@/components/home/lead-gen-widget';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-center justify-center px-6 py-20 text-center">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">
        UfuqAudit
      </p>
      <h1 className="mt-3 text-4xl font-bold tracking-tight sm:text-5xl">
        One score for SEO, AEO, GEO, performance &amp; security
      </h1>
      <p className="mt-4 max-w-xl text-[var(--muted)]">
        Enter a URL and get a 0–100 Ufuq Score across six categories, with an exact,
        points-ranked list of what to fix first.
      </p>

      <div className="mt-8 w-full max-w-xl">
        <LeadGenWidget />
      </div>

      <Link
        href="/projects/demo/audits/demo"
        className="mt-6 text-sm font-medium text-blue-600 underline underline-offset-4 hover:text-blue-700"
      >
        See a sample audit instead →
      </Link>
    </main>
  );
}
