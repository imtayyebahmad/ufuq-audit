/**
 * Shared error taxonomy for external API clients.
 *
 * The split that matters is retryable vs not. Resilience is deliberately NOT
 * reimplemented here as internal retry loops — that duplicates the M6 queue
 * topology (attempts, exponential backoff, per-queue rate limiting) and the
 * two would fight each other over pacing. Instead each client makes exactly
 * one HTTP call and classifies the outcome; the `enrich` queue's policy
 * (5 attempts, 2s exponential backoff, 60/min limiter) is what actually
 * supplies the retries.
 *
 * The one exception is auth failure: retrying a bad API key or a revoked OAuth
 * token five times before giving up is pure waste, since attempt 2 cannot
 * succeed where attempt 1 failed for a reason that hasn't changed. `AuthError`
 * is therefore also `NonRetryable`, a marker the worker's queue runtime
 * recognises (see apps/worker/src/queues/runtime.ts) to fail the job on the
 * first attempt instead of exhausting the policy.
 */

/** Marker: retrying this error can never succeed without external action. */
export interface NonRetryable {
  readonly nonRetryable: true;
}

export function isNonRetryable(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as Partial<NonRetryable>).nonRetryable === true;
}

export class IntegrationError extends Error {
  readonly provider: string;
  readonly status: number | null;

  constructor(provider: string, message: string, status: number | null = null) {
    super(message);
    this.name = 'IntegrationError';
    this.provider = provider;
    this.status = status;
  }
}

/** No API key/token configured, or the provider rejected it (401/403). */
export class AuthError extends IntegrationError implements NonRetryable {
  readonly nonRetryable = true as const;
  constructor(provider: string, message: string, status: number | null = null) {
    super(provider, message, status);
    this.name = 'AuthError';
  }
}

/** 429. Retryable — the queue's backoff and rate limiter handle pacing. */
export class RateLimitedError extends IntegrationError {
  readonly retryAfterMs: number | null;
  constructor(provider: string, message: string, retryAfterMs: number | null) {
    super(provider, message, 429);
    this.name = 'RateLimitedError';
    this.retryAfterMs = retryAfterMs;
  }
}

/** 5xx or a transport failure. Retryable. */
export class TransientError extends IntegrationError {
  constructor(provider: string, message: string, status: number | null = null) {
    super(provider, message, status);
    this.name = 'TransientError';
  }
}

/** A well-formed 4xx that isn't auth or rate-limiting — a bad request shape. */
export class RequestError extends IntegrationError implements NonRetryable {
  readonly nonRetryable = true as const;
  constructor(provider: string, message: string, status: number | null = null) {
    super(provider, message, status);
    this.name = 'RequestError';
  }
}

/** Parse `Retry-After`: either delta-seconds or an HTTP-date. */
export function parseRetryAfterMs(header: string | null, now: () => number = Date.now): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const when = Date.parse(header);
  if (Number.isNaN(when)) return null;
  return Math.max(0, when - now());
}

/**
 * Classify a fetch Response into the taxonomy above. Does not consume the body.
 */
export function classifyHttpError(
  provider: string,
  status: number,
  statusText: string,
  retryAfterHeader: string | null,
): IntegrationError {
  if (status === 401 || status === 403) {
    return new AuthError(provider, `${provider} rejected the credentials (${status} ${statusText})`, status);
  }
  if (status === 429) {
    return new RateLimitedError(provider, `${provider} rate limit exceeded (429)`, parseRetryAfterMs(retryAfterHeader));
  }
  if (status >= 500) {
    return new TransientError(provider, `${provider} returned ${status} ${statusText}`, status);
  }
  return new RequestError(provider, `${provider} rejected the request (${status} ${statusText})`, status);
}
