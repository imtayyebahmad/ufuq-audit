import {
  fail,
  listThreshold,
  NOT_APPLICABLE,
  numericThreshold,
  PASS,
  type Rule,
  type SiteContext,
} from './types.ts';

/** Security engine — 8 rules. */

/** Headers that disclose exact software versions. */
const VERSION_DISCLOSING_HEADERS = ['server', 'x-powered-by', 'x-generator', 'x-aspnet-version'];
const VERSION_PATTERN = /\d+\.\d+/;

export const SECURITY_RULES: Rule[] = [
  {
    key: 'sec.https.not-enforced',
    scope: 'SITE',
    evaluate: (site) =>
      site.probes.httpsEnforced
        ? PASS
        : fail({
            found: site.probes.isHttps ? 'http:// does not redirect to https://' : 'site served over plain HTTP',
            expected: '301 from http:// to https://',
          }),
  },

  {
    key: 'sec.ssl.invalid',
    scope: 'SITE',
    evaluate: (site) => {
      // Not measurable on a plain-HTTP origin — there is no certificate to
      // judge. Reporting a pass would be as wrong as reporting a failure.
      if (site.probes.tlsValid === null) return NOT_APPLICABLE;
      return site.probes.tlsValid ? PASS : fail({ found: 'invalid or untrusted certificate' });
    },
  },

  {
    key: 'sec.ssl.expiring',
    scope: 'SITE',
    evaluate: (site) => {
      const days = site.probes.tlsDaysToExpiry;
      if (days === null) return NOT_APPLICABLE;
      const warn = numericThreshold(site, 'sec.ssl.expiring', 'warnDaysBeforeExpiry', 30);
      return days > warn ? PASS : fail({ daysToExpiry: days, warnThreshold: warn });
    },
  },

  {
    key: 'sec.mixed-content',
    scope: 'PAGE',
    evaluate: (unit, site) => {
      if (unit.extracted === null) return NOT_APPLICABLE;
      // Mixed content is only a concept on an HTTPS page.
      if (!site.probes.isHttps) return NOT_APPLICABLE;
      const insecure = [...unit.extracted.html.matchAll(/\b(?:src|href)\s*=\s*["'](http:\/\/[^"']+)["']/gi)]
        .map((m) => m[1]!)
        .filter((url) => !url.startsWith('http://localhost') && !url.startsWith('http://127.'));
      return insecure.length === 0 ? PASS : fail({ count: insecure.length, examples: insecure.slice(0, 5) });
    },
  },

  {
    key: 'sec.hsts.missing',
    scope: 'SITE',
    evaluate: (site) => {
      // HSTS on a plain-HTTP site is meaningless: browsers ignore the header
      // when it does not arrive over TLS.
      if (!site.probes.isHttps) return NOT_APPLICABLE;
      const hsts = site.probes.headers['strict-transport-security'];
      if (!hsts) return fail({ found: 'no Strict-Transport-Security header' });
      const maxAge = Number.parseInt(hsts.match(/max-age=(\d+)/i)?.[1] ?? '', 10);
      const min = numericThreshold(site, 'sec.hsts.missing', 'minMaxAge', 31_536_000);
      return Number.isFinite(maxAge) && maxAge >= min ? PASS : fail({ found: hsts, minMaxAge: min });
    },
  },

  {
    key: 'sec.csp.missing',
    scope: 'SITE',
    evaluate: (site) => {
      const csp =
        site.probes.headers['content-security-policy'] ??
        site.probes.headers['content-security-policy-report-only'];
      return csp ? PASS : fail({ found: 'no Content-Security-Policy header' });
    },
  },

  {
    key: 'sec.headers.missing',
    scope: 'SITE',
    evaluate: (site) => {
      const required = listThreshold(site, 'sec.headers.missing', 'requiredHeaders', [
        'x-content-type-options', 'x-frame-options', 'referrer-policy',
      ]);
      const missing = required.filter((header) => !site.probes.headers[header]);
      return missing.length === 0 ? PASS : fail({ missing });
    },
  },

  {
    key: 'sec.server.version-exposed',
    scope: 'SITE',
    evaluate: (site) => {
      const exposed = VERSION_DISCLOSING_HEADERS.filter((header) => {
        const value = site.probes.headers[header];
        return value !== undefined && VERSION_PATTERN.test(value);
      }).map((header) => `${header}: ${site.probes.headers[header]}`);
      return exposed.length === 0 ? PASS : fail({ exposed });
    },
  },
];

export type { SiteContext };
