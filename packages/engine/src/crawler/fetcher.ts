/**
 * HTTP fetcher for the crawl tier.
 *
 * Built on the platform `fetch` (undici) rather than axios so the engine keeps
 * zero runtime dependencies and can be executed with bare `node`.
 *
 * Redirects are followed **manually** (`redirect: 'manual'`). Automatic
 * following would collapse the hop sequence that `tech.redirect.chain`,
 * `tech.redirect.loop`, and `tech.redirect.temporary` exist to detect — the
 * chain is data we are hired to report, not an implementation detail.
 */

export interface RedirectHop {
  url: string;
  status: number;
  location: string;
}

export interface FetchResult {
  /** URL originally requested. */
  requestedUrl: string;
  /** URL that finally produced a non-3xx response. */
  finalUrl: string;
  status: number | null;
  statusChain: number[];
  redirectChain: RedirectHop[];
  headers: Record<string, string>;
  contentType: string | null;
  body: string | null;
  bytes: number;
  timingMs: number;
  attempts: number;
  /** True when the redirect chain re-visited a URL. */
  isRedirectLoop: boolean;
  /** True when the chain exceeded maxRedirects without resolving. */
  redirectLimitHit: boolean;
  error: string | null;
  /** Body was skipped: not HTML, or over maxBytes. */
  bodySkippedReason: 'NON_HTML' | 'TOO_LARGE' | null;
}

export interface FetchOptions {
  userAgent?: string;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  /** Retries for transport errors and 5xx. 4xx is never retried. */
  maxRetries?: number;
  retryBaseMs?: number;
  acceptLanguage?: string;
  /** Injectable for tests; defaults to globalThis.fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable delay, so retry tests do not actually sleep. */
  sleepImpl?: (ms: number) => Promise<void>;
}

export const DEFAULT_USER_AGENT = 'UfuqAuditBot/1.0 (+https://ufuqaudit.com/bot)';

const DEFAULTS = {
  userAgent: DEFAULT_USER_AGENT,
  timeoutMs: 20_000,
  maxRedirects: 5,
  maxBytes: 5_000_000,
  maxRetries: 2,
  retryBaseMs: 300,
  acceptLanguage: 'en-US,en;q=0.9',
};

const HTML_TYPES = ['text/html', 'application/xhtml+xml'];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function isHtml(contentType: string | null): boolean {
  if (!contentType) return false;
  const base = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return HTML_TYPES.includes(base);
}

function headersToObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

/** 5xx and 429 are worth retrying; 4xx is a settled answer. */
function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 429;
}

/**
 * Fetch one URL, following redirects manually and recording every hop.
 *
 * Never throws: transport failures are returned as `error` so a single bad URL
 * can never abort a crawl.
 */
export async function fetchUrl(url: string, options: FetchOptions = {}): Promise<FetchResult> {
  const opts = { ...DEFAULTS, ...options };
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const doSleep = options.sleepImpl ?? sleep;
  const startedAt = Date.now();

  const result: FetchResult = {
    requestedUrl: url,
    finalUrl: url,
    status: null,
    statusChain: [],
    redirectChain: [],
    headers: {},
    contentType: null,
    body: null,
    bytes: 0,
    timingMs: 0,
    attempts: 0,
    isRedirectLoop: false,
    redirectLimitHit: false,
    error: null,
    bodySkippedReason: null,
  };

  let current = url;
  const seen = new Set<string>([url]);

  for (let hop = 0; hop <= opts.maxRedirects; hop++) {
    let response: Response | null = null;
    let lastError: string | null = null;

    // ---- attempt loop (transport errors + retryable statuses) ----
    for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
      result.attempts++;
      try {
        response = await doFetch(current, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(opts.timeoutMs),
          headers: {
            'User-Agent': opts.userAgent,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': opts.acceptLanguage,
            'Accept-Encoding': 'gzip, deflate, br',
          },
        });
        lastError = null;
        if (!isRetryableStatus(response.status) || attempt === opts.maxRetries) break;
        await doSleep(opts.retryBaseMs * 2 ** attempt);
      } catch (err) {
        response = null;
        lastError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        if (attempt === opts.maxRetries) break;
        await doSleep(opts.retryBaseMs * 2 ** attempt);
      }
    }

    if (!response) {
      result.error = lastError ?? 'fetch failed';
      result.finalUrl = current;
      result.timingMs = Date.now() - startedAt;
      return result;
    }

    result.status = response.status;
    result.statusChain.push(response.status);
    result.finalUrl = current;
    result.headers = headersToObject(response.headers);

    // ---- redirect? ----
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      let next: string;
      try {
        next = new URL(location, current).toString();
      } catch {
        result.error = `Invalid redirect target: ${location}`;
        result.timingMs = Date.now() - startedAt;
        return result;
      }

      result.redirectChain.push({ url: current, status: response.status, location: next });

      if (seen.has(next)) {
        result.isRedirectLoop = true;
        result.finalUrl = next;
        result.timingMs = Date.now() - startedAt;
        return result;
      }
      seen.add(next);
      current = next;

      if (hop === opts.maxRedirects) {
        result.redirectLimitHit = true;
        result.finalUrl = current;
        result.timingMs = Date.now() - startedAt;
        return result;
      }
      continue;
    }

    // ---- terminal response ----
    result.contentType = response.headers.get('content-type');

    const declaredLength = Number.parseInt(result.headers['content-length'] ?? '', 10);
    if (Number.isFinite(declaredLength) && declaredLength > opts.maxBytes) {
      result.bytes = declaredLength;
      result.bodySkippedReason = 'TOO_LARGE';
      result.timingMs = Date.now() - startedAt;
      // Drain so the socket can be reused rather than left hanging.
      await response.arrayBuffer().catch(() => undefined);
      return result;
    }

    if (!isHtml(result.contentType)) {
      result.bodySkippedReason = 'NON_HTML';
      const buf = await response.arrayBuffer().catch(() => new ArrayBuffer(0));
      result.bytes = buf.byteLength;
      result.timingMs = Date.now() - startedAt;
      return result;
    }

    try {
      const buf = Buffer.from(await response.arrayBuffer());
      result.bytes = buf.byteLength;
      if (buf.byteLength > opts.maxBytes) {
        result.bodySkippedReason = 'TOO_LARGE';
      } else {
        result.body = buf.toString('utf8');
      }
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err);
    }

    result.timingMs = Date.now() - startedAt;
    return result;
  }

  result.redirectLimitHit = true;
  result.timingMs = Date.now() - startedAt;
  return result;
}

/**
 * Per-host politeness gate.
 *
 * The crawler is the only thing standing between a customer's origin server and
 * a self-inflicted outage, so this enforces both a minimum inter-request delay
 * (honouring `Crawl-delay`) and a hard concurrency ceiling.
 */
export class HostRateLimiter {
  private readonly lastRequest = new Map<string, number>();
  private readonly inFlight = new Map<string, number>();
  private readonly queue: Array<() => void> = [];
  private readonly minDelayMs: number;
  private readonly maxConcurrentPerHost: number;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(
    minDelayMs: number,
    maxConcurrentPerHost: number,
    sleepImpl: (ms: number) => Promise<void> = sleep,
    now: () => number = Date.now,
  ) {
    this.minDelayMs = minDelayMs;
    this.maxConcurrentPerHost = maxConcurrentPerHost;
    this.sleepImpl = sleepImpl;
    this.now = now;
  }

  async acquire(host: string): Promise<void> {
    while ((this.inFlight.get(host) ?? 0) >= this.maxConcurrentPerHost) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    const last = this.lastRequest.get(host);
    if (last !== undefined) {
      const wait = this.minDelayMs - (this.now() - last);
      if (wait > 0) await this.sleepImpl(wait);
    }
    this.lastRequest.set(host, this.now());
    this.inFlight.set(host, (this.inFlight.get(host) ?? 0) + 1);
  }

  release(host: string): void {
    const count = (this.inFlight.get(host) ?? 1) - 1;
    if (count <= 0) this.inFlight.delete(host);
    else this.inFlight.set(host, count);
    this.queue.shift()?.();
  }
}
