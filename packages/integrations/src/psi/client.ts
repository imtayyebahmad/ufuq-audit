import { AuthError, classifyHttpError, IntegrationError } from '../errors.ts';
import type { PsiResponse, PsiStrategy } from './types.ts';

/**
 * PageSpeed Insights v5 client.
 *
 * One call, one classified outcome — see errors.ts for why this does not loop
 * internally. Never executed against the live API in this environment: there
 * is no `PAGESPEED_API_KEY` configured here, so this is verified against a
 * fetch fake built from Google's documented response shape, not a real call.
 */

const PSI_ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
const PROVIDER = 'PageSpeed Insights';

export interface PsiClientOptions {
  apiKey: string | null | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  endpoint?: string;
}

export async function fetchPagespeedInsights(
  url: string,
  strategy: PsiStrategy,
  options: PsiClientOptions,
): Promise<PsiResponse> {
  // Checked before any network call: an absent key can never succeed, and
  // failing fast here means the worker never burns a retry attempt on it.
  if (!options.apiKey) {
    throw new AuthError(PROVIDER, 'PAGESPEED_API_KEY is not configured');
  }

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const endpoint = options.endpoint ?? PSI_ENDPOINT;

  const query = new URLSearchParams({
    url,
    key: options.apiKey,
    strategy,
    category: 'performance',
  });

  let response: Response;
  try {
    response = await doFetch(`${endpoint}?${query.toString()}`, {
      method: 'GET',
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
  } catch (err) {
    // A network-level failure (DNS, timeout, connection reset) is transient by
    // nature, but classifyHttpError needs a status code — represent it as a
    // 5xx-shaped TransientError instead of duplicating that branch here.
    throw classifyHttpError(PROVIDER, 503, err instanceof Error ? err.message : String(err), null);
  }

  if (!response.ok) {
    throw classifyHttpError(PROVIDER, response.status, response.statusText, response.headers.get('retry-after'));
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    throw new IntegrationError(PROVIDER, `Unparsable PSI response: ${err instanceof Error ? err.message : String(err)}`);
  }

  return body as PsiResponse;
}
