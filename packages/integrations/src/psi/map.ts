import { AUDIT_IDS, type PsiResponse, type PsiStrategy } from './types.ts';

/**
 * PSI response -> the flat shape both the worker's `PerformanceSample` and
 * `@ufuq/scoring`'s `PerformanceInput` use.
 *
 * Field key names (`lcpMs`, `clsScore`, `cls`, ...) are chosen to match
 * `PerformanceInput.lab` / `.field` in packages/scoring/src/types.ts exactly,
 * so `PrismaEnrichmentStore.rescore` can pass a saved sample's `lab`/`field`
 * straight into `calculateUfuqScore` with no renaming step to get wrong.
 */

export interface MappedPerformanceSample {
  url: string;
  strategy: 'MOBILE' | 'DESKTOP';
  lighthouseScore: number | null;
  lab: Record<string, number | null>;
  field: Record<string, number | null>;
  lighthouseVersion: string | null;
  fieldSource: 'URL' | 'ORIGIN' | 'NONE';
}

function score100(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null;
}

function numeric(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function mapPsiResponse(url: string, strategy: PsiStrategy, response: PsiResponse): MappedPerformanceSample {
  const audits = response.lighthouseResult?.audits ?? {};
  const lab: Record<string, number | null> = {
    fcpMs: numeric(audits[AUDIT_IDS.fcp]?.numericValue),
    lcpMs: numeric(audits[AUDIT_IDS.lcp]?.numericValue),
    clsScore: numeric(audits[AUDIT_IDS.cls]?.numericValue),
    tbtMs: numeric(audits[AUDIT_IDS.tbt]?.numericValue),
    siMs: numeric(audits[AUDIT_IDS.si]?.numericValue),
    ttiMs: numeric(audits[AUDIT_IDS.tti]?.numericValue),
    ttfbMs: numeric(audits[AUDIT_IDS.ttfb]?.numericValue),
  };

  // Field data is per-URL when Chrome has enough traffic for that exact page,
  // else PSI falls back to the origin-wide bucket. Preferring the more
  // specific one when both exist is what "field data reflects real users"
  // should mean for THIS page, not the site in aggregate.
  const perUrl = response.loadingExperience?.metrics;
  const perOrigin = response.originLoadingExperience?.metrics;
  const fieldMetrics = perUrl ?? perOrigin;
  const fieldSource: MappedPerformanceSample['fieldSource'] = perUrl ? 'URL' : perOrigin ? 'ORIGIN' : 'NONE';

  const field: Record<string, number | null> = {
    lcpMs: numeric(fieldMetrics?.LARGEST_CONTENTFUL_PAINT_MS?.percentile),
    fcpMs: numeric(fieldMetrics?.FIRST_CONTENTFUL_PAINT_MS?.percentile),
    inpMs: numeric(fieldMetrics?.INTERACTION_TO_NEXT_PAINT?.percentile),
    // CrUX reports CLS as an integer percentile scaled by 100 (e.g. 6 -> 0.06),
    // documented in the CrUX API reference — undo the scaling to match the
    // 0-0.25+ range `calculatePerformanceScore` expects.
    cls: numeric(fieldMetrics?.CUMULATIVE_LAYOUT_SHIFT_SCORE?.percentile) === null
      ? null
      : (fieldMetrics!.CUMULATIVE_LAYOUT_SHIFT_SCORE!.percentile! / 100),
    ttfbMs: numeric(fieldMetrics?.EXPERIMENTAL_TIME_TO_FIRST_BYTE?.percentile),
  };

  return {
    url,
    strategy: strategy === 'mobile' ? 'MOBILE' : 'DESKTOP',
    lighthouseScore: score100(response.lighthouseResult?.categories?.performance?.score),
    lab,
    field,
    lighthouseVersion: response.lighthouseResult?.lighthouseVersion ?? null,
    fieldSource,
  };
}
