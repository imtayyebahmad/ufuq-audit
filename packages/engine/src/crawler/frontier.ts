import { isSameSite, normalizeAndHash, type NormalizeOptions } from './normalize.ts';
import { isAllowed, type RobotsTxt } from './robots.ts';

/**
 * Frontier admission policy — decides whether a discovered URL is allowed into
 * the crawl, and records *why* when it is not.
 *
 * Keeping the reason is the point. "We crawled 47 of your 300 pages" is
 * useless; "212 excluded by your include pattern, 41 blocked by robots.txt" is
 * an actionable answer, and it is the first thing a customer asks when the page
 * count looks wrong.
 */

export type RejectReason =
  | 'NON_CRAWLABLE'
  | 'OFF_SITE'
  | 'TOO_DEEP'
  | 'EXCLUDED'
  | 'NOT_INCLUDED'
  | 'BLOCKED_BY_ROBOTS'
  | 'PAGE_LIMIT'
  | 'ALREADY_SEEN';

export interface FrontierPolicy {
  /** Origin of the seed URL — defines "internal". */
  origin: string;
  maxDepth: number;
  maxPages: number;
  followSubdomains?: boolean;
  /** Glob-ish patterns (`*` wildcard). Empty means "everything". */
  includePatterns?: readonly string[];
  excludePatterns?: readonly string[];
  respectRobots?: boolean;
  robots?: RobotsTxt | null;
  userAgent?: string;
  normalize?: NormalizeOptions;
}

export interface AdmissionResult {
  admitted: boolean;
  url: string | null;
  urlHash: string | null;
  reason: RejectReason | null;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

/** Patterns are matched against path + query, not the whole URL. */
function pathAndQuery(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

export class Frontier {
  private readonly include: RegExp[];
  private readonly exclude: RegExp[];
  private readonly rejections = new Map<RejectReason, number>();
  private readonly policy: FrontierPolicy;

  constructor(policy: FrontierPolicy) {
    this.policy = policy;
    this.include = (policy.includePatterns ?? []).map(globToRegExp);
    this.exclude = (policy.excludePatterns ?? []).map(globToRegExp);
  }

  private reject(reason: RejectReason): AdmissionResult {
    this.rejections.set(reason, (this.rejections.get(reason) ?? 0) + 1);
    return { admitted: false, url: null, urlHash: null, reason };
  }

  /**
   * @param href   Raw href as authored.
   * @param base   Response URL of the page it was found on.
   * @param depth  Depth this URL would occupy.
   * @param admittedSoFar Count of URLs already in the frontier.
   */
  admit(href: string, base: string, depth: number, admittedSoFar: number): AdmissionResult {
    const normalized = normalizeAndHash(href, base, this.policy.normalize);
    if (!normalized) return this.reject('NON_CRAWLABLE');

    const { url, hash } = normalized;

    if (!isSameSite(url, this.policy.origin, { includeSubdomains: this.policy.followSubdomains ?? false })) {
      return this.reject('OFF_SITE');
    }
    if (depth > this.policy.maxDepth) return this.reject('TOO_DEEP');
    if (admittedSoFar >= this.policy.maxPages) return this.reject('PAGE_LIMIT');

    const target = pathAndQuery(url);
    if (this.exclude.some((re) => re.test(target))) return this.reject('EXCLUDED');
    if (this.include.length > 0 && !this.include.some((re) => re.test(target))) {
      return this.reject('NOT_INCLUDED');
    }

    if (this.policy.respectRobots !== false && this.policy.robots) {
      const allowed = isAllowed(this.policy.robots, this.policy.userAgent ?? '*', url);
      if (!allowed) {
        // Recorded, but returned as admitted:false — the URL is still worth
        // persisting as BLOCKED_BY_ROBOTS so the audit can report it.
        this.rejections.set('BLOCKED_BY_ROBOTS', (this.rejections.get('BLOCKED_BY_ROBOTS') ?? 0) + 1);
        return { admitted: false, url, urlHash: hash, reason: 'BLOCKED_BY_ROBOTS' };
      }
    }

    return { admitted: true, url, urlHash: hash, reason: null };
  }

  /** Rejection tally, for `CrawlJob` stats and the crawl-coverage report. */
  stats(): Record<RejectReason, number> {
    const out = {} as Record<RejectReason, number>;
    for (const [reason, count] of this.rejections) out[reason] = count;
    return out;
  }
}
