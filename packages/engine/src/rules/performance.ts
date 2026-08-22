import {
  fail,
  NOT_APPLICABLE,
  numericThreshold,
  PASS,
  withIndexableHtml,
  type Rule,
  type SiteContext,
} from './types.ts';

/**
 * Performance engine — 6 rules.
 *
 * These are the *actionable* half of the PERFORMANCE bucket: things visible in
 * the markup and headers that a developer can change. The measured half (Core
 * Web Vitals) comes from PageSpeed Insights during enrichment and is blended
 * 75/25 with these by @ufuq/scoring. Checks say what to change; metrics say
 * whether it worked.
 */

/** Scripts/styles in <head> without defer/async block the first paint. */
function countRenderBlocking(html: string): { scripts: number; styles: number } {
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  const scripts = [...head.matchAll(/<script\b([^>]*)>/gi)].filter((m) => {
    const attrs = m[1] ?? '';
    if (/\btype\s*=\s*["']?(application\/(ld\+json|json)|module)/i.test(attrs)) return false;
    if (/\b(defer|async)\b/i.test(attrs)) return false;
    return /\bsrc\s*=/.test(attrs);
  }).length;
  const styles = [...head.matchAll(/<link\b([^>]*)>/gi)].filter((m) => {
    const attrs = m[1] ?? '';
    if (!/\brel\s*=\s*["']?stylesheet/i.test(attrs)) return false;
    // media="print" and preload variants do not block rendering.
    if (/\bmedia\s*=\s*["']?print/i.test(attrs)) return false;
    return true;
  }).length;
  return { scripts, styles };
}

export const PERFORMANCE_RULES: Rule[] = [
  {
    key: 'perf.render-blocking',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        const { scripts, styles } = countRenderBlocking(page.html);
        return scripts + styles === 0 ? PASS : fail({ scripts, styles });
      }),
  },

  {
    key: 'perf.image.unoptimized',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        if (page.record.imagesTotal === 0) return NOT_APPLICABLE;
        const legacy = page.images.imagesLegacyFormat;
        const noSrcset = page.images.imagesWithoutSrcset;
        return legacy === 0 && noSrcset === 0
          ? PASS
          : fail({ legacyFormat: legacy, withoutSrcset: noSrcset, total: page.record.imagesTotal });
      }),
  },

  {
    key: 'perf.image.missing-dimensions',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        if (page.record.imagesTotal === 0) return NOT_APPLICABLE;
        const missing = page.images.imagesMissingDimensions;
        return missing === 0 ? PASS : fail({ missing, total: page.record.imagesTotal });
      }),
  },

  {
    key: 'perf.compression.missing',
    scope: 'SITE',
    evaluate: (site) =>
      site.probes.textCompressionEnabled
        ? PASS
        : fail({ found: site.probes.headers['content-encoding'] ?? 'none', expected: 'br or gzip' }),
  },

  {
    key: 'perf.cache-headers.missing',
    scope: 'SITE',
    evaluate: (site) => {
      const cacheControl = site.probes.headers['cache-control'] ?? '';
      const maxAge = Number.parseInt(cacheControl.match(/max-age=(\d+)/i)?.[1] ?? '', 10);
      const min = numericThreshold(site, 'perf.cache-headers.missing', 'minMaxAgeSeconds', 2_592_000);
      if (!Number.isFinite(maxAge)) return fail({ found: cacheControl || 'no Cache-Control', min });
      return maxAge >= min ? PASS : fail({ found: maxAge, min });
    },
  },

  {
    key: 'perf.payload.excessive',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (unit.extracted === null) return NOT_APPLICABLE;
      const max = numericThreshold(site, 'perf.payload.excessive', 'maxTransferBytes', 2_097_152);
      const bytes = unit.crawl.contentLength ?? unit.extracted.record.htmlSizeBytes;
      return bytes <= max ? PASS : fail({ found: bytes, max });
    },
  },
];

export type { SiteContext };
