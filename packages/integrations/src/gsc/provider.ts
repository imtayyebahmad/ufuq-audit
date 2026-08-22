import { querySearchAnalytics } from './client.ts';

/**
 * Implements the worker's `SearchAnalyticsProvider` port
 * (apps/worker/src/processors/enrich.processor.ts).
 *
 * Credential lifecycle (decrypt, check expiry, refresh, persist, mark
 * REVOKED) is deliberately NOT this class's job — that lives in
 * `PrismaGscCredentialsSource` (packages/database), which is Postgres-shaped
 * and belongs with the rest of the repository layer. This class only knows
 * "give me a valid token for this origin, or tell me there isn't one."
 */

export interface MappedSearchAnalyticsRow {
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscCredentialsResolver {
  /**
   * Null means "no Search Console property connected for this project" — an
   * expected, common state, not an error. A resolver that cannot refresh an
   * expired token should throw (AuthError, typically), not return null: those
   * are different facts for the caller to log differently.
   */
  resolve(origin: string): Promise<{ siteUrl: string; accessToken: string } | null>;
}

export interface SearchConsoleProviderOptions {
  credentials: GscCredentialsResolver;
  /** Days of history to pull, ending `lagDays` before today. Default 28/3. */
  windowDays?: number;
  lagDays?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export class SearchConsoleProvider {
  private readonly options: Required<Pick<SearchConsoleProviderOptions, 'windowDays' | 'lagDays' | 'now'>> &
    SearchConsoleProviderOptions;

  constructor(options: SearchConsoleProviderOptions) {
    this.options = {
      windowDays: options.windowDays ?? 28,
      // GSC's own documentation: expect roughly a 2-3 day reporting lag.
      lagDays: options.lagDays ?? 3,
      now: options.now ?? (() => new Date()),
      ...options,
    };
  }

  async fetch(origin: string): Promise<MappedSearchAnalyticsRow[]> {
    const resolved = await this.options.credentials.resolve(origin);
    if (!resolved) return [];

    const end = new Date(this.options.now().getTime() - this.options.lagDays * 86_400_000);
    const start = new Date(end.getTime() - this.options.windowDays * 86_400_000);

    const rows = await querySearchAnalytics({
      siteUrl: resolved.siteUrl,
      accessToken: resolved.accessToken,
      startDate: isoDate(start),
      endDate: isoDate(end),
      fetchImpl: this.options.fetchImpl,
      timeoutMs: this.options.timeoutMs,
    });

    return rows.map((row) => ({
      page: row.keys[0] ?? '',
      clicks: row.clicks,
      impressions: row.impressions,
      ctr: row.ctr,
      position: row.position,
    }));
  }
}
