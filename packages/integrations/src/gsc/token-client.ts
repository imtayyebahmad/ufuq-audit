import { AuthError, classifyHttpError, IntegrationError } from '../errors.ts';
import type { TokenRefreshResponse } from './types.ts';

/**
 * Google OAuth2 refresh-token exchange.
 *
 * A refresh call happens at most once per enrichment job (the access token is
 * cached by the caller for the job's lifetime), so this is not on any hot
 * path — correctness matters far more than call volume here.
 */

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const PROVIDER = 'Google OAuth';

export interface RefreshOptions {
  refreshToken: string;
  clientId: string | null | undefined;
  clientSecret: string | null | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  endpoint?: string;
}

/** Google's revocation signal — refreshing will never succeed again without a new grant. */
const INVALID_GRANT = 'invalid_grant';

export async function refreshAccessToken(options: RefreshOptions): Promise<TokenRefreshResponse> {
  if (!options.clientId || !options.clientSecret) {
    throw new AuthError(PROVIDER, 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured');
  }
  if (!options.refreshToken) {
    throw new AuthError(PROVIDER, 'No refresh token on file for this integration');
  }

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const body = new URLSearchParams({
    client_id: options.clientId,
    client_secret: options.clientSecret,
    refresh_token: options.refreshToken,
    grant_type: 'refresh_token',
  });

  let response: Response;
  try {
    response = await doFetch(options.endpoint ?? TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch (err) {
    throw classifyHttpError(PROVIDER, 503, err instanceof Error ? err.message : String(err), null);
  }

  if (!response.ok) {
    // Google reports revocation as 400 invalid_grant, not 401/403 — the
    // generic classifier would file it as a non-retryable RequestError, which
    // is directionally right but loses the specific "reconnect the account"
    // signal the caller needs to update GscIntegration.status = REVOKED.
    const text = await response.text().catch(() => '');
    if (response.status === 400 && text.includes(INVALID_GRANT)) {
      throw new AuthError(PROVIDER, 'Refresh token was revoked; the user must reconnect Search Console', 400);
    }
    throw classifyHttpError(PROVIDER, response.status, text || response.statusText, response.headers.get('retry-after'));
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (err) {
    throw new IntegrationError(PROVIDER, `Unparsable token response: ${err instanceof Error ? err.message : String(err)}`);
  }

  const parsed = json as Partial<TokenRefreshResponse>;
  if (!parsed.access_token || typeof parsed.expires_in !== 'number') {
    throw new IntegrationError(PROVIDER, 'Token response missing access_token or expires_in');
  }
  return parsed as TokenRefreshResponse;
}
