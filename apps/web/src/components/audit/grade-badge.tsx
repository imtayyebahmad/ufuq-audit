import { gradeBandFor } from '@ufuq/scoring';

/** Small pill badge for a letter grade — used next to the gauge and in lists. */
export function GradeBadge({ score, size = 'md' }: { score: number; size?: 'sm' | 'md' }) {
  const band = gradeBandFor(score);
  const padding = size === 'sm' ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1 text-sm';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full font-semibold ${padding}`}
      style={{ backgroundColor: `${band.color}1a`, color: band.color }}
      title={band.label}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: band.color }} />
      {band.grade} · {band.label}
    </span>
  );
}
