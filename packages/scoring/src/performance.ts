import {
  FIELD_METRIC_WEIGHTS,
  LAB_METRIC_WEIGHTS,
  METRIC_CURVES,
  PERFORMANCE_BLEND,
} from './constants.ts';
import { clamp, logNormalScore, round, weightedMean } from './statistics.ts';
import type { PerformanceInput } from './types.ts';

export interface PerformanceBreakdown {
  /** 0-100, or null when there is no usable performance data at all. */
  score: number | null;
  labScore: number | null;
  fieldScore: number | null;
  /** Where the number came from — surfaced in the UI so the score is defensible. */
  source: 'FIELD_AND_LAB' | 'FIELD_ONLY' | 'LAB_ONLY' | 'NONE';
  metrics: Array<{
    id: string;
    label: string;
    value: number | null;
    unit: 'ms' | 'score';
    /** 0-100 contribution of this metric. */
    score: number | null;
    weight: number;
    rating: 'GOOD' | 'NEEDS_IMPROVEMENT' | 'POOR' | 'UNKNOWN';
    origin: 'FIELD' | 'LAB';
  }>;
}

function rate(score: number | null): 'GOOD' | 'NEEDS_IMPROVEMENT' | 'POOR' | 'UNKNOWN' {
  if (score === null) return 'UNKNOWN';
  if (score >= 90) return 'GOOD';
  if (score >= 50) return 'NEEDS_IMPROVEMENT';
  return 'POOR';
}

function metricScore(curve: { p10: number; median: number }, value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return null;
  return logNormalScore(curve, value) * 100;
}

/**
 * Compute the Performance category score (the 15% bucket).
 *
 * Precedence:
 *   1. CrUX field data (real users) — weighted 60% when available.
 *   2. Lighthouse lab data — the PSI `performance` score if PSI returned one,
 *      otherwise a Lighthouse-weighted composite of the individual lab metrics.
 *
 * Returns `null` when neither source produced anything, which makes the whole
 * PERFORMANCE category Not Applicable and renormalises the other five weights.
 */
export function calculatePerformanceScore(input: PerformanceInput | null | undefined): PerformanceBreakdown {
  const metrics: PerformanceBreakdown['metrics'] = [];

  if (!input) {
    return { score: null, labScore: null, fieldScore: null, source: 'NONE', metrics };
  }

  // ---- Field (CrUX) -------------------------------------------------------
  const field = input.field ?? {};
  const fieldLcp = metricScore(METRIC_CURVES.LCP, field.lcpMs);
  const fieldInp = metricScore(METRIC_CURVES.INP, field.inpMs);
  const fieldCls = metricScore(METRIC_CURVES.CLS, field.cls);
  const fieldTtfb = metricScore(METRIC_CURVES.TTFB, field.ttfbMs);

  const fieldScore = weightedMean([
    { value: fieldLcp, weight: FIELD_METRIC_WEIGHTS.LCP },
    { value: fieldInp, weight: FIELD_METRIC_WEIGHTS.INP },
    { value: fieldCls, weight: FIELD_METRIC_WEIGHTS.CLS },
    { value: fieldTtfb, weight: FIELD_METRIC_WEIGHTS.TTFB },
  ]);

  metrics.push(
    { id: 'LCP', label: 'Largest Contentful Paint', value: field.lcpMs ?? null, unit: 'ms', score: fieldLcp, weight: FIELD_METRIC_WEIGHTS.LCP, rating: rate(fieldLcp), origin: 'FIELD' },
    { id: 'INP', label: 'Interaction to Next Paint', value: field.inpMs ?? null, unit: 'ms', score: fieldInp, weight: FIELD_METRIC_WEIGHTS.INP, rating: rate(fieldInp), origin: 'FIELD' },
    { id: 'CLS', label: 'Cumulative Layout Shift', value: field.cls ?? null, unit: 'score', score: fieldCls, weight: FIELD_METRIC_WEIGHTS.CLS, rating: rate(fieldCls), origin: 'FIELD' },
    { id: 'TTFB', label: 'Time to First Byte', value: field.ttfbMs ?? null, unit: 'ms', score: fieldTtfb, weight: FIELD_METRIC_WEIGHTS.TTFB, rating: rate(fieldTtfb), origin: 'FIELD' },
  );

  // ---- Lab (Lighthouse via PSI) ------------------------------------------
  const lab = input.lab ?? {};
  const labFcp = metricScore(METRIC_CURVES.FCP, lab.fcpMs);
  const labSi = metricScore(METRIC_CURVES.SI, lab.siMs);
  const labLcp = metricScore(METRIC_CURVES.LCP, lab.lcpMs);
  const labTbt = metricScore(METRIC_CURVES.TBT, lab.tbtMs);
  const labCls = metricScore(METRIC_CURVES.CLS, lab.clsScore);

  const labComposite = weightedMean([
    { value: labFcp, weight: LAB_METRIC_WEIGHTS.FCP },
    { value: labSi, weight: LAB_METRIC_WEIGHTS.SI },
    { value: labLcp, weight: LAB_METRIC_WEIGHTS.LCP },
    { value: labTbt, weight: LAB_METRIC_WEIGHTS.TBT },
    { value: labCls, weight: LAB_METRIC_WEIGHTS.CLS },
  ]);

  // Prefer the score PSI itself reported: it reflects the exact Lighthouse
  // version Google ran, so our number matches what the user can verify.
  const reported = input.lighthouseScore;
  const labScore =
    reported !== null && reported !== undefined && Number.isFinite(reported)
      ? clamp(reported, 0, 100)
      : labComposite;

  metrics.push(
    { id: 'LAB_FCP', label: 'First Contentful Paint (lab)', value: lab.fcpMs ?? null, unit: 'ms', score: labFcp, weight: LAB_METRIC_WEIGHTS.FCP, rating: rate(labFcp), origin: 'LAB' },
    { id: 'LAB_SI', label: 'Speed Index (lab)', value: lab.siMs ?? null, unit: 'ms', score: labSi, weight: LAB_METRIC_WEIGHTS.SI, rating: rate(labSi), origin: 'LAB' },
    { id: 'LAB_LCP', label: 'Largest Contentful Paint (lab)', value: lab.lcpMs ?? null, unit: 'ms', score: labLcp, weight: LAB_METRIC_WEIGHTS.LCP, rating: rate(labLcp), origin: 'LAB' },
    { id: 'LAB_TBT', label: 'Total Blocking Time (lab)', value: lab.tbtMs ?? null, unit: 'ms', score: labTbt, weight: LAB_METRIC_WEIGHTS.TBT, rating: rate(labTbt), origin: 'LAB' },
    { id: 'LAB_CLS', label: 'Cumulative Layout Shift (lab)', value: lab.clsScore ?? null, unit: 'score', score: labCls, weight: LAB_METRIC_WEIGHTS.CLS, rating: rate(labCls), origin: 'LAB' },
  );

  // ---- Blend --------------------------------------------------------------
  const hasField = fieldScore !== null;
  const hasLab = labScore !== null;

  let score: number | null;
  let source: PerformanceBreakdown['source'];

  if (hasField && hasLab) {
    score = fieldScore * PERFORMANCE_BLEND.field + labScore * PERFORMANCE_BLEND.lab;
    source = 'FIELD_AND_LAB';
  } else if (hasField) {
    score = fieldScore;
    source = 'FIELD_ONLY';
  } else if (hasLab) {
    score = labScore;
    source = 'LAB_ONLY';
  } else {
    score = null;
    source = 'NONE';
  }

  return {
    score: score === null ? null : round(clamp(score, 0, 100), 2),
    labScore: labScore === null ? null : round(labScore, 2),
    fieldScore: fieldScore === null ? null : round(fieldScore, 2),
    source,
    metrics,
  };
}
