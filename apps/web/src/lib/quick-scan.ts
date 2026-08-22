import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Instant lead-gen preview scan — fetches the user's homepage and runs a
 * handful of static HTML checks. Real, not simulated: this is the one place
 * in the app that fetches an arbitrary user-supplied URL from the server, so
 * it is also the one place that needs SSRF hardening (an attacker could
 * otherwise point this at 169.254.169.254, localhost, or an internal
 * 10.x/192.168.x host and use the response as a probe).
 */

export interface QuickScanCheck {
  label: string;
  passed: boolean;
  detail: string;
}

export interface QuickScanResult {
  url: string;
  domain: string;
  score: number;
  checks: QuickScanCheck[];
  fetchError?: string;
}

const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 8000;

function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local incl. cloud metadata (169.254.169.254)
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    return lower === '::1' || lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd') || lower === '::';
  }
  return true; // not a resolvable IP literal — treat unknown as unsafe
}

async function assertPublicHost(hostname: string): Promise<void> {
  if (hostname === 'localhost') throw new Error('This host cannot be scanned.');
  const records = await lookup(hostname, { all: true }).catch(() => {
    throw new Error('Could not resolve this domain.');
  });
  for (const r of records) {
    if (isPrivateAddress(r.address)) throw new Error('This host resolves to a private address and cannot be scanned.');
  }
}

/** Fetches one URL, manually validating and following redirects so a redirect can't bypass the host check. */
async function safeFetch(startUrl: URL): Promise<{ status: number; html: string; responseTimeMs: number }> {
  let current = startUrl;
  const start = Date.now();

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') {
      throw new Error('Only http:// and https:// URLs can be scanned.');
    }
    await assertPublicHost(current.hostname);

    const res = await fetch(current.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': 'UfuqAuditBot/1.0 (+quick-scan preview)' },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error(`Got a redirect (${res.status}) with no Location header.`);
      current = new URL(location, current);
      continue;
    }

    const html = await res.text();
    return { status: res.status, html, responseTimeMs: Date.now() - start };
  }

  throw new Error('Too many redirects.');
}

export async function runQuickScan(rawUrl: string): Promise<QuickScanResult> {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return { url: rawUrl, domain: rawUrl, score: 0, checks: [], fetchError: 'Enter a full URL, including https://' };
  }

  let status: number, html: string, responseTimeMs: number;
  try {
    ({ status, html, responseTimeMs } = await safeFetch(target));
  } catch (err) {
    return {
      url: target.toString(),
      domain: target.hostname,
      score: 0,
      checks: [],
      fetchError: err instanceof Error ? err.message : 'Could not reach this site.',
    };
  }

  const checks: QuickScanCheck[] = [];

  const isHttps = target.protocol === 'https:';
  checks.push({ label: 'HTTPS enabled', passed: isHttps, detail: isHttps ? 'Served over HTTPS.' : 'Not served over HTTPS.' });

  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = titleMatch?.[1]?.trim() ?? '';
  checks.push({
    label: 'Title tag present',
    passed: title.length > 0,
    detail: title ? `Found: "${title.slice(0, 60)}"` : 'No <title> tag found.',
  });

  const metaDescMatch = html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i);
  const hasMetaDesc = Boolean(metaDescMatch?.[1]?.trim());
  checks.push({ label: 'Meta description present', passed: hasMetaDesc, detail: hasMetaDesc ? 'Meta description found.' : 'No meta description found.' });

  const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  checks.push({ label: 'Mobile viewport tag', passed: hasViewport, detail: hasViewport ? 'Viewport meta tag present.' : 'No viewport meta tag found.' });

  const hasH1 = /<h1[^>]*>/i.test(html);
  checks.push({ label: 'H1 heading present', passed: hasH1, detail: hasH1 ? 'H1 found.' : 'No H1 heading found.' });

  const hasNoindex = /<meta[^>]+name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(html);
  checks.push({ label: 'Not blocked from indexing', passed: !hasNoindex, detail: hasNoindex ? 'Page has a noindex meta tag.' : 'No noindex tag found.' });

  const responded = status >= 200 && status < 400;
  checks.push({ label: 'Responded successfully', passed: responded, detail: `HTTP ${status} in ${responseTimeMs}ms.` });

  const score = Math.round((checks.filter((c) => c.passed).length / checks.length) * 100);

  return { url: target.toString(), domain: target.hostname, score, checks };
}
