import { gradeBandFor } from '@ufuq/scoring';

/** Radial Ufuq Score gauge. Pure SVG — no chart library on the critical path. */
export function ScoreGauge({ score, size = 200 }: { score: number; size?: number }) {
  const band = gradeBandFor(score);
  const stroke = 14;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  // Leave a 90° gap at the bottom so the arc reads as a gauge, not a pie ring.
  const arcFraction = 0.75;
  const arcLength = circumference * arcFraction;
  const filled = arcLength * (score / 100);

  return (
    <div className="flex flex-col items-center">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Ufuq Score ${score} out of 100, grade ${band.grade}`}>
        <g transform={`rotate(135 ${size / 2} ${size / 2})`}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="currentColor"
            className="text-slate-200 dark:text-slate-800"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${arcLength} ${circumference}`}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={band.color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${filled} ${circumference}`}
          />
        </g>
        <text
          x="50%"
          y="47%"
          textAnchor="middle"
          dominantBaseline="middle"
          className="fill-current"
          style={{ fontSize: size * 0.28, fontWeight: 700, letterSpacing: '-0.03em' }}
        >
          {score}
        </text>
        <text
          x="50%"
          y="66%"
          textAnchor="middle"
          dominantBaseline="middle"
          style={{ fontSize: size * 0.1, fontWeight: 600, fill: band.color }}
        >
          {band.grade} · {band.label}
        </text>
      </svg>
    </div>
  );
}
