import type { IssueTypeSeed } from './types.ts';

/** Security engine — 8 checks. Score bucket: SECURITY (10%). */
export const SECURITY_CHECKS: IssueTypeSeed[] = [
  {
    key: 'sec.https.not-enforced',
    name: 'HTTPS is not enforced',
    shortName: 'HTTPS not enforced',
    category: 'SECURITY',
    engine: 'security',
    scope: 'SITE',
    defaultSeverity: 'CRITICAL',
    weight: 9,
    effort: 'MEDIUM',
    description: 'The HTTP version of the site does not redirect to HTTPS with a 301.',
    whyItMatters:
      'HTTPS is a confirmed ranking signal and a prerequisite for HTTP/2 and modern browser APIs. Serving both protocols also splits link equity across two duplicate hosts.',
    howToFix:
      'Add a server-level 301 from http:// to https:// for every path, then update internal links and the sitemap to the HTTPS host.',
    tags: ['https', 'redirects', 'critical'],
  },
  {
    key: 'sec.ssl.invalid',
    name: 'TLS certificate is invalid',
    category: 'SECURITY',
    engine: 'security',
    scope: 'SITE',
    defaultSeverity: 'CRITICAL',
    weight: 9,
    effort: 'MEDIUM',
    description:
      'The certificate is expired, self-signed, hostname-mismatched, or chains to an untrusted root.',
    whyItMatters:
      'Browsers show a full-page interstitial before the site loads. Traffic collapses immediately and crawling stops.',
    howToFix:
      'Reissue a certificate from a trusted CA covering every served hostname, install the full chain, and automate renewal.',
    tags: ['tls', 'critical'],
  },
  {
    key: 'sec.ssl.expiring',
    name: 'TLS certificate expires soon',
    category: 'SECURITY',
    engine: 'security',
    scope: 'SITE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'LOW',
    description: 'The certificate expires within 30 days.',
    whyItMatters:
      'Expiry is a scheduled outage. It becomes a real one the moment renewal fails silently over a weekend.',
    howToFix: 'Renew now and set up automated renewal with expiry monitoring and alerting.',
    thresholds: { warnDaysBeforeExpiry: 30 },
    tags: ['tls', 'monitoring'],
  },
  {
    key: 'sec.mixed-content',
    name: 'Mixed content',
    category: 'SECURITY',
    engine: 'security',
    scope: 'PAGE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'MEDIUM',
    description: 'An HTTPS page loads scripts, styles, images, or iframes over plain HTTP.',
    whyItMatters:
      'Browsers block active mixed content outright, which breaks functionality, and downgrade the security indicator for passive mixed content.',
    howToFix:
      'Update every subresource URL to HTTPS. Add a Content-Security-Policy upgrade-insecure-requests directive as a safety net.',
    tags: ['https', 'csp'],
  },
  {
    key: 'sec.hsts.missing',
    name: 'HSTS header is missing',
    category: 'SECURITY',
    engine: 'security',
    scope: 'SITE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'LOW',
    description: 'Responses omit the Strict-Transport-Security header.',
    whyItMatters:
      'Without HSTS the first request of each session can be intercepted and downgraded before the redirect to HTTPS ever runs.',
    howToFix:
      'Send Strict-Transport-Security: max-age=31536000; includeSubDomains. Verify subdomains fully support HTTPS first.',
    aiPromptKey: 'sec.headers-config',
    thresholds: { minMaxAge: 31536000 },
    tags: ['headers', 'https'],
  },
  {
    key: 'sec.csp.missing',
    name: 'Content-Security-Policy is missing',
    category: 'SECURITY',
    engine: 'security',
    scope: 'SITE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 4,
    effort: 'MEDIUM',
    description: 'No Content-Security-Policy header is set.',
    whyItMatters:
      'CSP is the strongest available defence against cross-site scripting and injected third-party scripts.',
    howToFix:
      'Deploy a policy in Content-Security-Policy-Report-Only first, review the reports, then enforce.',
    aiPromptKey: 'sec.csp-policy',
    tags: ['headers', 'xss'],
  },
  {
    key: 'sec.headers.missing',
    name: 'Baseline security headers are missing',
    category: 'SECURITY',
    engine: 'security',
    scope: 'SITE',
    defaultSeverity: 'WARNING',
    weight: 4,
    effort: 'LOW',
    description:
      'One or more of X-Content-Type-Options, X-Frame-Options, and Referrer-Policy is absent.',
    whyItMatters:
      'These three headers block MIME-sniffing, clickjacking, and referrer leakage respectively. All are one-line configuration changes.',
    howToFix:
      'Set X-Content-Type-Options: nosniff, X-Frame-Options: SAMEORIGIN, and Referrer-Policy: strict-origin-when-cross-origin.',
    aiPromptKey: 'sec.headers-config',
    thresholds: {
      requiredHeaders: ['x-content-type-options', 'x-frame-options', 'referrer-policy'],
    },
    tags: ['headers'],
  },
  {
    key: 'sec.server.version-exposed',
    name: 'Server software version is exposed',
    category: 'SECURITY',
    engine: 'security',
    scope: 'SITE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 3,
    effort: 'LOW',
    description:
      'Server, X-Powered-By, or X-Generator headers disclose exact software versions.',
    whyItMatters:
      'Version disclosure lets attackers match your stack against known CVEs without probing. Cheap to remove, no downside.',
    howToFix: 'Suppress or genericise these headers at the web server, framework, or CDN layer.',
    tags: ['headers', 'hardening'],
  },
];
