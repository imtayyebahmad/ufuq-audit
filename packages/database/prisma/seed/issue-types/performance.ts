import type { IssueTypeSeed } from './types.ts';

/**
 * Performance engine — 6 checks. Score bucket: PERFORMANCE (15%).
 *
 * These are the *actionable* half of the bucket. The measured half comes from
 * Core Web Vitals via @ufuq/scoring's performance module; the two are blended
 * 75% metrics / 25% checks. Checks explain what to change, metrics say whether
 * it worked.
 */
export const PERFORMANCE_CHECKS: IssueTypeSeed[] = [
  {
    key: 'perf.render-blocking',
    name: 'Render-blocking resources',
    category: 'PERFORMANCE',
    engine: 'performance',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'MEDIUM',
    description: 'Stylesheets or synchronous scripts in <head> delay first paint.',
    whyItMatters:
      'Every render-blocking request must complete before anything appears on screen, directly inflating FCP and LCP.',
    howToFix:
      'Inline critical CSS, defer the rest, and add defer or async to scripts that are not needed for first paint.',
    aiPromptKey: 'perf.resource-hints',
    tags: ['core-web-vitals', 'lcp'],
  },
  {
    key: 'perf.image.unoptimized',
    name: 'Unoptimized images',
    category: 'PERFORMANCE',
    engine: 'performance',
    scope: 'PAGE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 4,
    effort: 'MEDIUM',
    description:
      'Images are served in legacy formats, without responsive srcset, or far larger than their rendered size.',
    whyItMatters:
      'Images are usually the largest payload on a page and the most common LCP element, so oversized images dominate load time on mobile connections.',
    howToFix:
      'Serve AVIF or WebP, generate a srcset for the real display widths, and lazy-load anything below the fold.',
    thresholds: { maxOversizeRatio: 1.5 },
    tags: ['images', 'core-web-vitals', 'lcp'],
  },
  {
    key: 'perf.image.missing-dimensions',
    name: 'Images without width and height',
    category: 'PERFORMANCE',
    engine: 'performance',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 4,
    effort: 'LOW',
    description: 'Image elements omit explicit width and height (or an aspect-ratio rule).',
    whyItMatters:
      'Without dimensions the browser cannot reserve space, so content jumps as images load. This is the leading cause of poor CLS.',
    howToFix:
      'Set width and height attributes matching the intrinsic aspect ratio, or declare aspect-ratio in CSS.',
    tags: ['images', 'core-web-vitals', 'cls'],
  },
  {
    key: 'perf.compression.missing',
    name: 'Text compression is not enabled',
    category: 'PERFORMANCE',
    engine: 'performance',
    scope: 'SITE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'LOW',
    description: 'HTML, CSS, and JS responses are served without gzip or Brotli encoding.',
    whyItMatters:
      'Compression typically cuts text payloads by 70-80%. Leaving it off is the cheapest large win available on any site.',
    howToFix: 'Enable Brotli (with gzip fallback) for text content types at the server or CDN.',
    tags: ['server', 'ttfb'],
  },
  {
    key: 'perf.cache-headers.missing',
    name: 'Inefficient cache policy',
    category: 'PERFORMANCE',
    engine: 'performance',
    scope: 'SITE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 4,
    effort: 'MEDIUM',
    description: 'Static assets are served with short or absent Cache-Control max-age.',
    whyItMatters:
      'Without long-lived caching, returning visitors re-download unchanged assets on every navigation.',
    howToFix:
      'Serve fingerprinted static assets with Cache-Control: public, max-age=31536000, immutable.',
    aiPromptKey: 'perf.cache-policy',
    thresholds: { minMaxAgeSeconds: 2592000 },
    tags: ['caching', 'server'],
  },
  {
    key: 'perf.payload.excessive',
    name: 'Excessive page weight',
    category: 'PERFORMANCE',
    engine: 'performance',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 4,
    effort: 'HIGH',
    description: 'Total transferred bytes exceed 2MB.',
    whyItMatters:
      'Heavy pages fail Core Web Vitals on mid-tier mobile hardware and metered connections, which is where most traffic actually is.',
    howToFix:
      'Audit the largest resources, drop unused JavaScript, split bundles by route, and subset fonts.',
    thresholds: { maxTransferBytes: 2097152 },
    tags: ['payload', 'core-web-vitals'],
  },
];
