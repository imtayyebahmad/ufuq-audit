import { classifyHttpError, IntegrationError } from '../errors.ts';
import type { SearchAnalyticsQueryResponse, SearchAnalyticsQueryRow } from './types.ts';

/**
 * Search Console Search Analytics query — one call, classified once. See
 * psi/client.ts and errors.ts for why there is no internal retry loop.
 *
 * Never executed against the live API here: there is no connected Search
 * Console property in this environment. Verified against a fetch fake built
 * from the documented v3 response shape.
 */

const PROVIDER = 'Search Console';
const DEFAULT_ROW_LIMIT = 500;

export interface SearchAnalyticsQueryOptions {
  siteUrl: string;
  accessToken: string;
  /** Inclusive, YYYY-MM-DD. GSC data lags roughly 2-3 days behind real time. */
  startDate: string;
  endDate: string;
  rowLimit?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  endpoint?: string;
}

function endpointFor(siteUrl: string, base: string): string {
  return `${base}/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
}

export async function querySearchAnalytics(options: SearchAnalyticsQueryOptions): Promise<SearchAnalyticsQueryRow[]> {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const base = options.endpoint ?? 'https://www.googleapis.com/webmasters/v3/sites';

  let response: Response;
  try {
    response = await doFetch(endpointFor(options.siteUrl, base), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        startDate: options.startDate,
        endDate: options.endDate,
        dimensions: ['page'],
        rowLimit: options.rowLimit ?? DEFAULT_ROW_LIMIT,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
  } catch (err) {
    throw classifyHttpError(PROVIDER, 503, err instanceof Error ? err.message : String(err), null);
  }

  if (!response.ok) {
    throw classifyHttpError(PROVIDER, response.status, response.statusText, response.headers.get('retry-after'));
  }

  let body: SearchAnalyticsQueryResponse;
  try {
    body = (await response.json()) as SearchAnalyticsQueryResponse;
  } catch (err) {
    throw new IntegrationError(PROVIDER, `Unparsable Search Analytics response: ${err instanceof Error ? err.message : String(err)}`);
  }

  // A property with no traffic in the window returns `{}`, not `{rows: []}` —
  // both mean "nothing to report", not an error.
  return body.rows ?? [];
}
