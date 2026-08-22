import { attr, normalizeText, resolveUrl, type PageDocument } from './parse.ts';

/**
 * Head metadata: title, description, robots directives, canonical, language,
 * hreflang, and the social card tags.
 */

export interface OpenGraphTags {
  title: string | null;
  description: string | null;
  image: string | null;
  url: string | null;
  type: string | null;
  siteName: string | null;
  locale: string | null;
  /** Everything found, including properties not modelled above. */
  all: Record<string, string>;
}

export interface TwitterTags {
  card: string | null;
  title: string | null;
  description: string | null;
  image: string | null;
  site: string | null;
  all: Record<string, string>;
}

export interface HreflangEntry {
  lang: string;
  href: string;
}

export interface MetaExtract {
  title: string | null;
  titleLength: number | null;
  metaDescription: string | null;
  metaDescriptionLength: number | null;
  metaRobots: string | null;
  canonicalUrl: string | null;
  /** Null when there is no canonical at all. */
  isSelfCanonical: boolean | null;
  langAttr: string | null;
  charset: string | null;
  viewport: string | null;
  hreflang: HreflangEntry[];
  ogTags: OpenGraphTags;
  twitterTags: TwitterTags;
  /** Duplicate head elements — a common CMS/plugin conflict. */
  duplicateTitleCount: number;
  duplicateDescriptionCount: number;
  duplicateCanonicalCount: number;
}

/**
 * `name` is case-insensitive per spec, and CMS output is inconsistent about it,
 * so selection has to be case-insensitive too.
 */
function metaByName(doc: PageDocument, name: string): string | null {
  const target = name.toLowerCase();
  let found: string | null = null;
  doc.$('meta[name]').each((_, el) => {
    if (found !== null) return;
    if ((doc.$(el).attr('name') ?? '').toLowerCase() === target) {
      const content = normalizeText(doc.$(el).attr('content'));
      if (content) found = content;
    }
  });
  return found;
}

function collectPrefixed(doc: PageDocument, attrName: 'property' | 'name', prefix: string) {
  const all: Record<string, string> = {};
  doc.$(`meta[${attrName}]`).each((_, el) => {
    const key = (doc.$(el).attr(attrName) ?? '').toLowerCase();
    if (!key.startsWith(prefix)) return;
    const content = normalizeText(doc.$(el).attr('content'));
    if (content && all[key] === undefined) all[key] = content;
  });
  return all;
}

export function extractMeta(doc: PageDocument): MetaExtract {
  const { $ } = doc;

  const titleEl = $('head title').first();
  const title = normalizeText(titleEl.text()) || null;
  const metaDescription = metaByName(doc, 'description');

  const canonicalRaw = $('link[rel~="canonical"]').first().attr('href');
  const canonicalUrl = resolveUrl(doc, canonicalRaw);

  // Twitter's own tags use `name`, but plenty of sites emit them with
  // `property` instead; accepting both avoids false "missing card" reports.
  const twitterAll = { ...collectPrefixed(doc, 'name', 'twitter:'), ...collectPrefixed(doc, 'property', 'twitter:') };
  const ogAll = { ...collectPrefixed(doc, 'property', 'og:'), ...collectPrefixed(doc, 'name', 'og:') };

  const hreflang: HreflangEntry[] = [];
  $('link[rel~="alternate"][hreflang]').each((_, el) => {
    const lang = normalizeText($(el).attr('hreflang'));
    const href = resolveUrl(doc, $(el).attr('href'));
    if (lang && href) hreflang.push({ lang, href });
  });

  return {
    title,
    titleLength: title === null ? null : title.length,
    metaDescription,
    metaDescriptionLength: metaDescription === null ? null : metaDescription.length,
    metaRobots: metaByName(doc, 'robots'),
    canonicalUrl,
    isSelfCanonical: canonicalUrl === null ? null : sameUrl(canonicalUrl, doc.url),
    langAttr: attr(doc, 'html', 'lang'),
    charset: attr(doc, 'meta[charset]', 'charset') ?? metaByName(doc, 'content-type'),
    viewport: metaByName(doc, 'viewport'),
    hreflang,
    ogTags: {
      title: ogAll['og:title'] ?? null,
      description: ogAll['og:description'] ?? null,
      image: resolveUrl(doc, ogAll['og:image'] ?? null),
      url: ogAll['og:url'] ?? null,
      type: ogAll['og:type'] ?? null,
      siteName: ogAll['og:site_name'] ?? null,
      locale: ogAll['og:locale'] ?? null,
      all: ogAll,
    },
    twitterTags: {
      card: twitterAll['twitter:card'] ?? null,
      title: twitterAll['twitter:title'] ?? null,
      description: twitterAll['twitter:description'] ?? null,
      image: resolveUrl(doc, twitterAll['twitter:image'] ?? null),
      site: twitterAll['twitter:site'] ?? null,
      all: twitterAll,
    },
    duplicateTitleCount: $('head title').length,
    duplicateDescriptionCount: $('meta[name]').filter((_, el) => (($(el).attr('name') ?? '').toLowerCase() === 'description')).length,
    duplicateCanonicalCount: $('link[rel~="canonical"]').length,
  };
}

/** URL equality ignoring the trailing slash and fragment. */
function sameUrl(a: string, b: string): boolean {
  const strip = (value: string) => {
    try {
      const url = new URL(value);
      url.hash = '';
      const path = url.pathname.endsWith('/') && url.pathname !== '/' ? url.pathname.slice(0, -1) : url.pathname;
      url.pathname = path;
      return url.toString();
    } catch {
      return value;
    }
  };
  return strip(a) === strip(b);
}

/**
 * Combined indexability verdict from the meta tag and the response header.
 * Either one saying noindex is decisive.
 */
export function resolveIndexability(
  metaRobots: string | null,
  xRobotsTag: string | null,
  httpStatus: number | null,
  canonicalUrl: string | null,
  pageUrl: string,
): { isIndexable: boolean; reason: string | null } {
  if (httpStatus !== null && httpStatus !== 200) {
    return { isIndexable: false, reason: 'NON_200' };
  }
  const directives = `${metaRobots ?? ''} ${xRobotsTag ?? ''}`.toLowerCase();
  if (/\bnoindex\b/.test(directives) || /\bnone\b/.test(directives)) {
    const fromMeta = /\bnoindex\b|\bnone\b/.test((metaRobots ?? '').toLowerCase());
    return { isIndexable: false, reason: fromMeta ? 'NOINDEX_META' : 'X_ROBOTS' };
  }
  if (canonicalUrl !== null && !sameUrl(canonicalUrl, pageUrl)) {
    return { isIndexable: false, reason: 'CANONICALISED' };
  }
  return { isIndexable: true, reason: null };
}
