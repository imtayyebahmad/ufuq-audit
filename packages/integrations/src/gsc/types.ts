/** Subset of the Google OAuth2 token endpoint and Search Console v3 API used here. */

export interface TokenRefreshResponse {
  access_token: string;
  expires_in: number; // seconds
  scope?: string;
  token_type?: string;
  /** Present only if Google issues a new one; refresh tokens are usually stable. */
  refresh_token?: string;
}

export interface SearchAnalyticsQueryRow {
  keys: string[]; // one entry per requested dimension, in order
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface SearchAnalyticsQueryResponse {
  rows?: SearchAnalyticsQueryRow[];
}

export interface GscCredentials {
  accessToken: string;
  /** Site as registered in Search Console: "sc-domain:example.com" or "https://example.com/". */
  siteUrl: string;
}
