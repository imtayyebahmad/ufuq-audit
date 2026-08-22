/**
 * robots.txt parser and evaluator — RFC 9309, plus the de-facto extensions
 * every major crawler honours (`Sitemap`, `Crawl-delay`, `Host`).
 *
 * Two consumers, one implementation:
 *   1. the crawler, deciding whether it may fetch a URL
 *   2. the GEO module, reporting which AI crawlers the site turns away
 *
 * Keeping these on one parser is the point — a discrepancy between "what we
 * crawled" and "what we told the customer about their robots.txt" would be a
 * credibility bug, not just an inconsistency.
 */

export interface RobotsRule {
  type: 'allow' | 'disallow';
  pattern: string;
  /** Specificity for longest-match resolution. */
  length: number;
}

export interface RobotsGroup {
  userAgents: string[];
  rules: RobotsRule[];
  crawlDelay: number | null;
}

export interface RobotsTxt {
  groups: RobotsGroup[];
  sitemaps: string[];
  host: string | null;
  /** True when the document had no group at all — everything is allowed. */
  isEmpty: boolean;
  /** Malformed lines, surfaced by the tech.robots.* checks. */
  errors: string[];
}

/** Google stops parsing after 500 KiB; matching that keeps verdicts identical. */
export const MAX_ROBOTS_BYTES = 512_000;

export const EMPTY_ROBOTS: RobotsTxt = {
  groups: [],
  sitemaps: [],
  host: null,
  isEmpty: true,
  errors: [],
};

// ---------------------------------------------------------------------------
//  Parsing
// ---------------------------------------------------------------------------

export function parseRobotsTxt(content: string): RobotsTxt {
  const errors: string[] = [];
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let host: string | null = null;

  // Strip BOM, then truncate the same way Google does.
  let text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  if (Buffer.byteLength(text, 'utf8') > MAX_ROBOTS_BYTES) {
    text = Buffer.from(text, 'utf8').subarray(0, MAX_ROBOTS_BYTES).toString('utf8');
    errors.push(`robots.txt exceeds ${MAX_ROBOTS_BYTES} bytes and was truncated`);
  }

  let current: RobotsGroup | null = null;
  // Consecutive User-agent lines share one group; a rule line closes the run.
  let acceptingAgents = false;

  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    const withoutComment = rawLine.split('#')[0] ?? '';
    const line = withoutComment.trim();
    if (!line) continue;

    const colon = line.indexOf(':');
    if (colon === -1) {
      errors.push(`Line ${i + 1}: missing ":" — "${line.slice(0, 60)}"`);
      continue;
    }

    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    switch (field) {
      case 'user-agent':
      case 'useragent': {
        if (!value) {
          errors.push(`Line ${i + 1}: empty User-agent`);
          break;
        }
        if (current && acceptingAgents) {
          current.userAgents.push(value.toLowerCase());
        } else {
          current = { userAgents: [value.toLowerCase()], rules: [], crawlDelay: null };
          groups.push(current);
          acceptingAgents = true;
        }
        break;
      }

      case 'allow':
      case 'disallow': {
        if (!current) {
          // Rules before any User-agent line are orphaned and ignored, which
          // is what every real crawler does.
          errors.push(`Line ${i + 1}: ${field} outside any User-agent group`);
          break;
        }
        acceptingAgents = false;
        // "Disallow:" with no value means "allow everything" — equivalent to
        // simply having no rule, so it is dropped rather than special-cased.
        if (value === '') break;
        current.rules.push({
          type: field === 'allow' ? 'allow' : 'disallow',
          pattern: value,
          length: value.length,
        });
        break;
      }

      case 'crawl-delay': {
        if (!current) break;
        acceptingAgents = false;
        const delay = Number.parseFloat(value);
        if (Number.isFinite(delay) && delay >= 0) current.crawlDelay = delay;
        else errors.push(`Line ${i + 1}: invalid Crawl-delay "${value}"`);
        break;
      }

      // Sitemap and Host are document-scoped, not group-scoped.
      case 'sitemap': {
        if (value) sitemaps.push(value);
        break;
      }
      case 'host': {
        if (value && !host) host = value.toLowerCase();
        break;
      }

      default:
        // Unknown fields are ignored by spec, not an error.
        break;
    }
  }

  return {
    groups,
    sitemaps: [...new Set(sitemaps)],
    host,
    isEmpty: groups.length === 0,
    errors,
  };
}

// ---------------------------------------------------------------------------
//  Evaluation
// ---------------------------------------------------------------------------

/** `UfuqAuditBot/1.0 (+https://...)` -> `ufuqauditbot` */
export function productToken(userAgent: string): string {
  const first = userAgent.trim().split(/[\s/]/)[0] ?? '';
  return first.toLowerCase();
}

/**
 * Pick the group governing this crawler.
 *
 * Per RFC 9309 the most specific match wins: the longest User-agent value that
 * prefixes our product token. `*` is a fallback used only when nothing specific
 * matches — a site with an explicit `User-agent: GPTBot` group is NOT also
 * subject to the `*` group.
 */
export function findGroup(robots: RobotsTxt, userAgent: string): RobotsGroup | null {
  const token = productToken(userAgent);
  let best: RobotsGroup | null = null;
  let bestLength = -1;

  for (const group of robots.groups) {
    for (const agent of group.userAgents) {
      if (agent === '*') continue;
      if (token.startsWith(agent) && agent.length > bestLength) {
        best = group;
        bestLength = agent.length;
      }
    }
  }
  if (best) return best;

  return robots.groups.find((g) => g.userAgents.includes('*')) ?? null;
}

/**
 * Match a robots path pattern against a request path.
 * `*` matches any run of characters; `$` anchors the end (only meaningful last).
 */
export function matchesPattern(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;

  let regex = '';
  for (const char of body) {
    if (char === '*') regex += '.*';
    else regex += char.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }

  try {
    return new RegExp(`^${regex}${anchored ? '$' : ''}`).test(path);
  } catch {
    return false;
  }
}

/** Path + query, which is what robots rules actually match against. */
function requestPath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url.startsWith('/') ? url : `/${url}`;
  }
}

/**
 * May `userAgent` fetch `url`?
 *
 * Resolution order: longest matching pattern wins; on equal length, Allow beats
 * Disallow. No matching group, or no matching rule, means allowed.
 */
export function isAllowed(robots: RobotsTxt, userAgent: string, url: string): boolean {
  if (robots.isEmpty) return true;

  const group = findGroup(robots, userAgent);
  if (!group || group.rules.length === 0) return true;

  const path = requestPath(url);
  let winner: RobotsRule | null = null;

  for (const rule of group.rules) {
    if (!matchesPattern(rule.pattern, path)) continue;
    if (
      winner === null ||
      rule.length > winner.length ||
      (rule.length === winner.length && rule.type === 'allow')
    ) {
      winner = rule;
    }
  }

  return winner === null ? true : winner.type === 'allow';
}

export function getCrawlDelay(robots: RobotsTxt, userAgent: string): number | null {
  return findGroup(robots, userAgent)?.crawlDelay ?? null;
}

/**
 * How to treat a robots.txt fetch that did not return 200.
 *
 * Mirrors Google: missing means unrestricted, but a server error means we back
 * off rather than assume permission we cannot verify.
 */
export function robotsPolicyForStatus(
  status: number | null,
): 'PARSE' | 'ALLOW_ALL' | 'DISALLOW_ALL' {
  if (status === 200) return 'PARSE';
  if (status !== null && status >= 400 && status < 500) return 'ALLOW_ALL';
  return 'DISALLOW_ALL'; // 5xx, network failure, timeout
}

// ---------------------------------------------------------------------------
//  AI crawler registry (GEO module)
// ---------------------------------------------------------------------------

export interface AiCrawler {
  /** Product token as it appears in robots.txt. */
  token: string;
  label: string;
  operator: string;
  /** What blocking it costs the customer. */
  surface: 'TRAINING' | 'RETRIEVAL' | 'BOTH';
  /** IssueType.key raised when this bot is disallowed, if any. */
  issueKey?: string;
}

export const AI_CRAWLERS: readonly AiCrawler[] = [
  { token: 'GPTBot', label: 'GPTBot', operator: 'OpenAI', surface: 'TRAINING', issueKey: 'geo.crawler.gptbot-blocked' },
  { token: 'OAI-SearchBot', label: 'OAI-SearchBot', operator: 'OpenAI', surface: 'RETRIEVAL', issueKey: 'geo.crawler.oai-searchbot-blocked' },
  { token: 'ChatGPT-User', label: 'ChatGPT-User', operator: 'OpenAI', surface: 'RETRIEVAL' },
  { token: 'ClaudeBot', label: 'ClaudeBot', operator: 'Anthropic', surface: 'BOTH', issueKey: 'geo.crawler.claudebot-blocked' },
  { token: 'anthropic-ai', label: 'anthropic-ai', operator: 'Anthropic', surface: 'TRAINING' },
  { token: 'Claude-Web', label: 'Claude-Web', operator: 'Anthropic', surface: 'RETRIEVAL' },
  { token: 'Claude-User', label: 'Claude-User', operator: 'Anthropic', surface: 'RETRIEVAL' },
  { token: 'Claude-SearchBot', label: 'Claude-SearchBot', operator: 'Anthropic', surface: 'RETRIEVAL' },
  { token: 'PerplexityBot', label: 'PerplexityBot', operator: 'Perplexity', surface: 'RETRIEVAL', issueKey: 'geo.crawler.perplexitybot-blocked' },
  { token: 'Perplexity-User', label: 'Perplexity-User', operator: 'Perplexity', surface: 'RETRIEVAL' },
  { token: 'Google-Extended', label: 'Google-Extended', operator: 'Google', surface: 'BOTH', issueKey: 'geo.crawler.google-extended-blocked' },
  { token: 'Applebot-Extended', label: 'Applebot-Extended', operator: 'Apple', surface: 'TRAINING' },
  { token: 'CCBot', label: 'CCBot', operator: 'Common Crawl', surface: 'TRAINING' },
  { token: 'Bytespider', label: 'Bytespider', operator: 'ByteDance', surface: 'TRAINING' },
  { token: 'Amazonbot', label: 'Amazonbot', operator: 'Amazon', surface: 'BOTH' },
  { token: 'meta-externalagent', label: 'meta-externalagent', operator: 'Meta', surface: 'TRAINING' },
  { token: 'cohere-ai', label: 'cohere-ai', operator: 'Cohere', surface: 'TRAINING' },
  { token: 'YouBot', label: 'YouBot', operator: 'You.com', surface: 'RETRIEVAL' },
  { token: 'Diffbot', label: 'Diffbot', operator: 'Diffbot', surface: 'TRAINING' },
  { token: 'Timpibot', label: 'Timpibot', operator: 'Timpi', surface: 'TRAINING' },
];

export interface AiCrawlerVerdict extends AiCrawler {
  allowed: boolean;
  /** True when robots.txt names this bot explicitly rather than via `*`. */
  explicit: boolean;
}

/**
 * Evaluate every known AI crawler against this robots.txt.
 *
 * Feeds `GeoAnalysis.aiCrawlerAccess` and the five `geo.crawler.*` checks.
 * Evaluated at the site root, which is what those site-scope checks assert.
 */
export function evaluateAiCrawlers(robots: RobotsTxt, testPath = '/'): AiCrawlerVerdict[] {
  return AI_CRAWLERS.map((bot) => {
    const token = bot.token.toLowerCase();
    const explicit = robots.groups.some((g) => g.userAgents.some((a) => a !== '*' && token.startsWith(a)));
    return {
      ...bot,
      allowed: isAllowed(robots, bot.token, testPath),
      explicit,
    };
  });
}

/** Candidate sitemap URLs: those declared in robots.txt, then the conventions. */
export function discoverSitemapUrls(robots: RobotsTxt, origin: string): string[] {
  const found = new Set<string>();
  for (const raw of robots.sitemaps) {
    try {
      found.add(new URL(raw, origin).toString());
    } catch {
      /* malformed Sitemap: line — already recorded in robots.errors */
    }
  }
  if (found.size === 0) {
    for (const path of ['/sitemap.xml', '/sitemap_index.xml', '/sitemap-index.xml']) {
      try {
        found.add(new URL(path, origin).toString());
      } catch {
        /* unreachable for these literals */
      }
    }
  }
  return [...found];
}
