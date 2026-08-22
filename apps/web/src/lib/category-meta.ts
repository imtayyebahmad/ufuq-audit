import type { IssueSeverity, ScoreCategory } from '@ufuq/scoring';

/**
 * Shared display copy for score categories and severities — pulled out of
 * overview-dashboard.tsx so the Issue Explorer (Phase 3 Step 2) uses the same
 * labels/colors instead of drifting from a second copy.
 *
 * `CONTENT_SEO` displays as "On-Page SEO" per product decision — the internal
 * identifier stays `CONTENT_SEO` throughout the schema/scoring engine/catalog.
 */
export const CATEGORY_LABEL: Record<ScoreCategory, string> = {
  TECHNICAL_SEO: 'Technical SEO',
  CONTENT_SEO: 'On-Page SEO',
  PERFORMANCE: 'Performance',
  AEO: 'AEO',
  GEO: 'GEO / AI Visibility',
  SECURITY: 'Security',
};

export const CATEGORY_BLURB: Record<ScoreCategory, string> = {
  TECHNICAL_SEO: 'Crawlability, indexability, canonicals, redirects, internal links',
  CONTENT_SEO: 'Titles, meta, headings, media, structured data',
  PERFORMANCE: 'Core Web Vitals, payload, caching',
  AEO: 'Answer extractability for AI answer engines',
  GEO: 'AI crawler access, entity clarity, E-E-A-T',
  SECURITY: 'TLS, HTTPS enforcement, security headers',
};

export const SEVERITY_COLOR: Record<IssueSeverity, string> = {
  CRITICAL: '#DC2626',
  ERROR: '#F97316',
  WARNING: '#EAB308',
  OPPORTUNITY: '#2563EB',
};

export const SEVERITY_LABEL: Record<IssueSeverity, string> = {
  CRITICAL: 'Critical',
  ERROR: 'Error',
  WARNING: 'Warning',
  OPPORTUNITY: 'Opportunity',
};
