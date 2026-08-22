import { gradeBandFor } from '@ufuq/scoring';

/** Small labeled 0-100 bar meter — used for AEO/GEO sub-scores. */
export function MetricBar({ label, value }: { label: string; value: number }) {
  const band = gradeBandFor(value);
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs">
        <span className="font-medium">{label}</span>
        <span className="font-semibold tabular-nums" style={{ color: band.color }}>{Math.round(value)}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
        <div className="h-full rounded-full" style={{ width: `${value}%`, backgroundColor: band.color }} />
      </div>
    </div>
  );
}
