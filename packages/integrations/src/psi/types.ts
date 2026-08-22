/** Subset of the PageSpeed Insights v5 response this client actually reads. */

export interface PsiAuditRef {
  numericValue?: number;
}

export interface PsiLighthouseResult {
  lighthouseVersion?: string;
  categories?: {
    performance?: { score?: number | null };
    accessibility?: { score?: number | null };
    'best-practices'?: { score?: number | null };
    seo?: { score?: number | null };
  };
  audits?: Record<string, PsiAuditRef>;
}

export interface PsiMetricSummary {
  percentile?: number;
  category?: 'FAST' | 'AVERAGE' | 'SLOW';
}

export interface PsiLoadingExperience {
  overall_category?: 'FAST' | 'AVERAGE' | 'SLOW';
  metrics?: {
    LARGEST_CONTENTFUL_PAINT_MS?: PsiMetricSummary;
    INTERACTION_TO_NEXT_PAINT?: PsiMetricSummary;
    CUMULATIVE_LAYOUT_SHIFT_SCORE?: PsiMetricSummary;
    FIRST_CONTENTFUL_PAINT_MS?: PsiMetricSummary;
    EXPERIMENTAL_TIME_TO_FIRST_BYTE?: PsiMetricSummary;
  };
}

export interface PsiResponse {
  lighthouseResult?: PsiLighthouseResult;
  /** Field data (CrUX) for the exact URL. Absent when the URL has no CrUX history. */
  loadingExperience?: PsiLoadingExperience;
  /** Field data for the URL's origin. Falls back to this when per-URL data is absent. */
  originLoadingExperience?: PsiLoadingExperience;
}

export type PsiStrategy = 'mobile' | 'desktop';

/** Lighthouse audit ids this client reads, kept in one place so a Google
 * rename only needs one edit. */
export const AUDIT_IDS = {
  fcp: 'first-contentful-paint',
  lcp: 'largest-contentful-paint',
  cls: 'cumulative-layout-shift',
  tbt: 'total-blocking-time',
  si: 'speed-index',
  tti: 'interactive',
  ttfb: 'server-response-time',
} as const;
