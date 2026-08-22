import { AuthError } from '../../../integrations/src/errors.ts';
import { refreshAccessToken } from '../../../integrations/src/gsc/token-client.ts';
import type { GscCredentialsResolver } from '../../../integrations/src/gsc/provider.ts';
import { decryptToken, encryptToken } from '../crypto.ts';
import type { PrismaLike } from '../prisma-port.ts';

/**
 * Postgres-backed `GscCredentialsResolver`.
 *
 * Owns the OAuth token lifecycle: decrypt, check expiry, refresh, persist,
 * and — the resilience case the milestone actually asks for — mark the
 * integration REVOKED so every subsequent audit skips straight to "not
 * connected" instead of repeating a doomed refresh call.
 *
 * `resolve(origin)` keys off `Domain.hostname` rather than a project id
 * because the worker's `SearchAnalyticsProvider` port (established in M6) is
 * `fetch(origin: string)` — no project id travels with it. The lookup chain
 * `Domain.hostname -> Domain.projectId -> GscIntegration.projectId` uses
 * relations that already exist in schema.prisma; extending the port instead
 * would mean redoing M6.
 */

const EXPIRY_BUFFER_MS = 60_000;

export interface GscCredentialsSourceOptions {
  clientId: string | null | undefined;
  clientSecret: string | null | undefined;
  encryptionKey: string | null | undefined;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export class PrismaGscCredentialsSource implements GscCredentialsResolver {
  private readonly client: PrismaLike;
  private readonly options: GscCredentialsSourceOptions;

  constructor(client: PrismaLike, options: GscCredentialsSourceOptions) {
    this.client = client;
    this.options = options;
  }

  async resolve(origin: string): Promise<{ siteUrl: string; accessToken: string } | null> {
    const hostname = normalizeHostname(origin);
    if (!hostname) return null;

    const domains = (await this.client.domain.findMany({ where: { hostname } })) as Array<{ projectId: string }>;
    const domain = domains[0];
    if (!domain) return null; // this origin has no Project/Domain on record at all

    const integrations = (await this.client.gscIntegration.findMany({
      where: { projectId: domain.projectId },
    })) as Array<Record<string, unknown>>;
    const integration = integrations[0];
    // No connection is the overwhelmingly common case (GSC is opt-in) and is
    // not an error — most audits will hit this line and stop here.
    if (!integration) return null;
    if (integration['status'] === 'REVOKED') return null;

    const now = (this.options.now ?? (() => new Date()))();
    const siteUrl = String(integration['siteUrl']);
    const expiresAt = integration['tokenExpiresAt'] ? new Date(integration['tokenExpiresAt'] as string) : null;
    const stillValid = expiresAt !== null && expiresAt.getTime() - EXPIRY_BUFFER_MS > now.getTime();

    if (stillValid && integration['accessTokenEnc']) {
      try {
        const accessToken = decryptToken(String(integration['accessTokenEnc']), this.options.encryptionKey);
        return { siteUrl, accessToken };
      } catch (err) {
        // A stored token that looks unexpired but will not decrypt (a wrong
        // or rotated ENCRYPTION_KEY, or corrupted data) is exactly as
        // permanent as an expired one that fails to refresh — it needed to be
        // caught here explicitly, or it would have propagated as a bare
        // DecryptionError straight out of `resolve()` on the "happy" path,
        // never reaching the refresh-and-classify logic below at all.
        const reason = `Stored access token could not be decrypted: ${err instanceof Error ? err.message : String(err)}`;
        await this.markError(String(integration['id']), reason);
        throw new AuthError('Google OAuth', reason);
      }
    }

    return this.refreshAndPersist(String(integration['id']), integration, siteUrl, now);
  }

  private async refreshAndPersist(
    integrationId: string,
    integration: Record<string, unknown>,
    siteUrl: string,
    now: Date,
  ): Promise<{ siteUrl: string; accessToken: string }> {
    const refreshTokenEnc = integration['refreshTokenEnc'];
    if (!refreshTokenEnc) {
      await this.markRevoked(integrationId, 'No refresh token on file');
      throw new AuthError('Google OAuth', 'No refresh token on file for this integration');
    }

    let refreshToken: string;
    try {
      refreshToken = decryptToken(String(refreshTokenEnc), this.options.encryptionKey);
    } catch (err) {
      // A decryption failure (wrong/rotated ENCRYPTION_KEY) is exactly as
      // permanent as a revoked token from the caller's point of view: no
      // amount of retrying fixes it without an operator stepping in.
      await this.markError(integrationId, `Cannot decrypt stored refresh token: ${err instanceof Error ? err.message : String(err)}`);
      throw new AuthError('Google OAuth', 'Stored refresh token could not be decrypted');
    }

    try {
      const refreshed = await refreshAccessToken({
        refreshToken,
        clientId: this.options.clientId,
        clientSecret: this.options.clientSecret,
        fetchImpl: this.options.fetchImpl,
      });

      const accessTokenEnc = encryptToken(refreshed.access_token, this.options.encryptionKey);
      const tokenExpiresAt = new Date(now.getTime() + refreshed.expires_in * 1000);

      await this.client.gscIntegration.update({
        where: { id: integrationId },
        data: {
          accessTokenEnc,
          tokenExpiresAt,
          status: 'CONNECTED',
          lastSyncedAt: now,
          lastSyncError: null,
          // Google occasionally rotates the refresh token on use; persist it
          // when offered so the next refresh does not fail on a stale one.
          ...(refreshed.refresh_token
            ? { refreshTokenEnc: encryptToken(refreshed.refresh_token, this.options.encryptionKey) }
            : {}),
        },
      });

      return { siteUrl, accessToken: refreshed.access_token };
    } catch (err) {
      if (err instanceof AuthError) {
        // Google told us plainly: this grant is dead until the user reconnects.
        await this.markRevoked(integrationId, err.message);
      } else {
        await this.markError(integrationId, err instanceof Error ? err.message : String(err));
      }
      throw err;
    }
  }

  private async markRevoked(integrationId: string, reason: string): Promise<void> {
    await this.client.gscIntegration
      .update({ where: { id: integrationId }, data: { status: 'REVOKED', lastSyncError: reason } })
      .catch(() => undefined);
  }

  private async markError(integrationId: string, reason: string): Promise<void> {
    await this.client.gscIntegration
      .update({ where: { id: integrationId }, data: { status: 'ERROR', lastSyncError: reason } })
      .catch(() => undefined);
  }
}

/** Domain.hostname is stored punycode-normalised, lowercase, no trailing dot. */
function normalizeHostname(origin: string): string | null {
  try {
    return new URL(origin).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}
