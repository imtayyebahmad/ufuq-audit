/**
 * Log-normal metric scoring, matching Lighthouse's model so our Performance
 * numbers line up with what users see in PageSpeed Insights.
 */

/** Complementary error function — Numerical Recipes 6.2 (|error| < 1.2e-7). */
export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + z / 2);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

/** erfc^-1(2 * 0.9) — the standardised x at which the curve returns 0.9. */
const INVERSE_ERFC_ONE_FIFTH = 0.9061938024368232;

/**
 * Score a "lower is better" metric on a log-normal curve.
 *
 * Returns 0.9 at `p10`, 0.5 at `median`, and decays smoothly toward 0.
 * Bounded to [0, 1] and monotonically decreasing in `value`.
 */
export function logNormalScore(curve: { p10: number; median: number }, value: number): number {
  const { p10, median } = curve;
  if (!Number.isFinite(value) || value <= 0) return 1;
  if (p10 <= 0 || median <= 0 || p10 >= median) {
    throw new Error(`Invalid log-normal curve: p10=${p10}, median=${median} (require 0 < p10 < median)`);
  }

  const standardized =
    ((Math.log(value) - Math.log(median)) * -INVERSE_ERFC_ONE_FIFTH) / (Math.log(p10) - Math.log(median));

  return clamp01(erfc(standardized) / 2);
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

/** Weighted mean that ignores undefined components and renormalises. */
export function weightedMean(parts: ReadonlyArray<{ value: number | null | undefined; weight: number }>): number | null {
  let sum = 0;
  let weight = 0;
  for (const part of parts) {
    if (part.value === null || part.value === undefined || !Number.isFinite(part.value)) continue;
    if (part.weight <= 0) continue;
    sum += part.value * part.weight;
    weight += part.weight;
  }
  return weight > 0 ? sum / weight : null;
}

/** Round half-up to `digits` decimals, avoiding float drift like 0.1+0.2. */
export function round(value: number, digits = 0): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}
