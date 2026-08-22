/**
 * Escalation heuristic: is this page's content actually in the HTML we fetched?
 *
 * Rendering costs roughly 50-100x a static fetch in time and memory, so it has
 * to be earned. The decision is made from the static response alone — no
 * browser is started to find out whether a browser is needed.
 *
 * Deliberately biased toward *not* escalating. A false negative costs one
 * under-analysed page; a false positive on a 25,000-page crawl costs hours of
 * browser time and can exhaust a worker's memory.
 */

export type RenderSignal =
  | 'EMPTY_BODY'
  | 'SPA_ROOT_MARKER'
  | 'NOSCRIPT_WARNING'
  | 'HYDRATION_PAYLOAD'
  | 'NO_LINKS_WITH_SCRIPTS'
  | 'HIGH_SCRIPT_RATIO'
  | 'MISSING_TITLE_WITH_SCRIPTS';

/** Weights. Threshold is 2, so any one STRONG signal escalates on its own. */
const SIGNAL_WEIGHTS: Record<RenderSignal, number> = {
  EMPTY_BODY: 2,
  SPA_ROOT_MARKER: 2,
  NOSCRIPT_WARNING: 2,
  HYDRATION_PAYLOAD: 1,
  NO_LINKS_WITH_SCRIPTS: 1,
  HIGH_SCRIPT_RATIO: 1,
  MISSING_TITLE_WITH_SCRIPTS: 0.5,
};

export const ESCALATION_THRESHOLD = 2;

export interface RenderSignals {
  visibleTextLength: number;
  wordCount: number;
  scriptCount: number;
  scriptBytes: number;
  htmlBytes: number;
  scriptRatio: number;
  anchorCount: number;
  hasTitle: boolean;
  signals: RenderSignal[];
  score: number;
}

export interface EscalationDecision {
  escalate: boolean;
  /** Null when not escalating. */
  reason: string | null;
  signals: RenderSignals;
  /** Why we declined, when a policy rather than the content decided. */
  declinedBy: 'POLICY_OFF' | 'PLAN' | 'BUDGET' | 'CONTENT_LOOKS_COMPLETE' | 'NOT_HTML' | null;
}

/** Root elements frameworks mount into. Empty ones mean the page is a shell. */
const SPA_ROOT_PATTERNS: RegExp[] = [
  /<div[^>]+id\s*=\s*["'](?:root|app|__next|__nuxt|application)["'][^>]*>\s*<\/div>/i,
  /<(?:app-root|ion-app|ember-view)[^>]*>\s*<\/(?:app-root|ion-app|ember-view)>/i,
  /\bdata-reactroot\b/i,
  /\bng-version\s*=/i,
  /<div[^>]+id\s*=\s*["']app["'][^>]*>\s*(?:<!--[\s\S]*?-->)?\s*<\/div>/i,
];

const HYDRATION_PATTERNS: RegExp[] = [
  /__NEXT_DATA__/,
  /window\.__NUXT__/,
  /window\.__INITIAL_STATE__/,
  /window\.__APOLLO_STATE__/,
  /window\.__remixContext/,
  /self\.__next_f/,
];

const NOSCRIPT_WARNING =
  /<noscript[^>]*>[\s\S]{0,400}?(?:enable\s+javascript|javascript\s+is\s+(?:required|disabled)|need\s+to\s+enable\s+javascript|doesn't\s+work\s+properly\s+without\s+javascript)/i;

/** Strip everything that is not rendered prose. */
function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template[\s\S]*?<\/template>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface AnalyseOptions {
  /** Below this many words the body is treated as empty. */
  minWords?: number;
  /** Script bytes over total bytes, above which the page is mostly code. */
  scriptRatioThreshold?: number;
}

export function analyseRenderSignals(html: string, options: AnalyseOptions = {}): RenderSignals {
  const minWords = options.minWords ?? 50;
  const scriptRatioThreshold = options.scriptRatioThreshold ?? 0.5;

  const text = visibleText(html);
  const wordCount = text === '' ? 0 : text.split(/\s+/).length;

  const scripts = [...html.matchAll(/<script[\s\S]*?<\/script>/gi)];
  const scriptBytes = scripts.reduce((total, match) => total + match[0].length, 0);
  const externalScripts = [...html.matchAll(/<script\b[^>]*\bsrc\s*=/gi)].length;
  const scriptCount = scripts.length + externalScripts;
  const htmlBytes = html.length || 1;
  const scriptRatio = scriptBytes / htmlBytes;

  const anchorCount = [...html.matchAll(/<a\b[^>]*\bhref\s*=/gi)].length;
  const hasTitle = /<title[^>]*>\s*\S/i.test(html);

  const signals: RenderSignal[] = [];

  if (wordCount < minWords && scriptCount > 0) signals.push('EMPTY_BODY');
  if (SPA_ROOT_PATTERNS.some((pattern) => pattern.test(html))) signals.push('SPA_ROOT_MARKER');
  if (NOSCRIPT_WARNING.test(html)) signals.push('NOSCRIPT_WARNING');
  if (HYDRATION_PATTERNS.some((pattern) => pattern.test(html)) && wordCount < minWords * 4) {
    signals.push('HYDRATION_PAYLOAD');
  }
  // A page with scripts but no links is either a leaf or a client-side router.
  // Combined with anything else it is almost always the latter.
  if (anchorCount === 0 && scriptCount > 0) signals.push('NO_LINKS_WITH_SCRIPTS');
  if (scriptRatio > scriptRatioThreshold && wordCount < minWords * 4) signals.push('HIGH_SCRIPT_RATIO');
  if (!hasTitle && scriptCount > 0) signals.push('MISSING_TITLE_WITH_SCRIPTS');

  const score = signals.reduce((total, signal) => total + SIGNAL_WEIGHTS[signal], 0);

  return {
    visibleTextLength: text.length,
    wordCount,
    scriptCount,
    scriptBytes,
    htmlBytes,
    scriptRatio: Math.round(scriptRatio * 1000) / 1000,
    anchorCount,
    hasTitle,
    signals,
    score,
  };
}

export type RenderMode = 'off' | 'auto' | 'always';

export interface RenderPolicy {
  mode: RenderMode;
  /** Plan gate. `jsRenderingEnabled` is Pro and above. */
  planAllows: boolean;
  /**
   * Hard ceiling on rendered pages per crawl.
   *
   * Cost control, not an optimisation: without it one SPA-shaped site consumes
   * the entire worker's browser budget and starves every other audit.
   */
  maxRenderedPages: number;
  minWords?: number;
  scriptRatioThreshold?: number;
}

export const DEFAULT_RENDER_POLICY: RenderPolicy = {
  mode: 'off',
  planAllows: false,
  maxRenderedPages: 50,
};

export interface EscalationInput {
  html: string | null;
  contentType: string | null;
  httpStatus: number | null;
  /** How many pages this crawl has already rendered. */
  renderedSoFar: number;
}

/**
 * Decide whether to re-fetch this page through a browser.
 *
 * Order matters: the cheap policy gates run before the content analysis, so a
 * crawl with rendering disabled never pays for the regex work.
 */
export function decideEscalation(input: EscalationInput, policy: RenderPolicy): EscalationDecision {
  const empty: RenderSignals = {
    visibleTextLength: 0, wordCount: 0, scriptCount: 0, scriptBytes: 0, htmlBytes: 0,
    scriptRatio: 0, anchorCount: 0, hasTitle: false, signals: [], score: 0,
  };

  if (policy.mode === 'off') return { escalate: false, reason: null, signals: empty, declinedBy: 'POLICY_OFF' };
  if (!policy.planAllows) return { escalate: false, reason: null, signals: empty, declinedBy: 'PLAN' };
  if (input.renderedSoFar >= policy.maxRenderedPages) {
    return { escalate: false, reason: null, signals: empty, declinedBy: 'BUDGET' };
  }
  if (input.html === null || input.httpStatus !== 200) {
    return { escalate: false, reason: null, signals: empty, declinedBy: 'NOT_HTML' };
  }

  const signals = analyseRenderSignals(input.html, {
    minWords: policy.minWords,
    scriptRatioThreshold: policy.scriptRatioThreshold,
  });

  if (policy.mode === 'always') {
    return { escalate: true, reason: 'render policy is "always"', signals, declinedBy: null };
  }

  if (signals.score >= ESCALATION_THRESHOLD) {
    return {
      escalate: true,
      reason: `JS-dependent content suspected (${signals.signals.join(', ')})`,
      signals,
      declinedBy: null,
    };
  }

  return { escalate: false, reason: null, signals, declinedBy: 'CONTENT_LOOKS_COMPLETE' };
}
