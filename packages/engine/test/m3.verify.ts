/**
 * M3 exit criterion: every AuditPage field populated from a real crawl.
 *
 * Crawls the fixture site for real, extracts every page, then checks both
 * schema coverage (no field silently left undefined) and correctness against
 * the defects each fixture page was planted to expose.
 *
 *   node --experimental-strip-types packages/engine/test/m3.verify.ts
 */
import {
  Crawler,
  InMemoryCrawlStore,
  analyseReadability,
  countSyllables,
  extractPage,
  extractPages,
  finalizeSiteWide,
  isQuestionHeading,
  isSelfContained,
  looksLikeDefinition,
  parseDocument,
  extractMeta,
  extractSchema,
  type AuditPageRecord,
  type ExtractedPage,
} from '../src/index.ts';
import { startFixtureServer } from './fixture/server.ts';

let failures = 0;
function assert(name: string, cond: boolean, detail = '') {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) failures++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = Object.is(actual, expected);
  assert(name, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const server = await startFixtureServer();
const ORIGIN = server.origin;

try {
  console.log(`\nCrawling fixture site at ${ORIGIN}...`);
  const store = new InMemoryCrawlStore();
  const crawler = new Crawler(
    { startUrl: `${ORIGIN}/`, maxPages: 100, minDelayMs: 0, userAgent: 'UfuqAuditBot/1.0', fetchOptions: { maxRetries: 0 } },
    store,
  );
  const summary = await crawler.run();

  const extracted = extractPages(crawler.crawledPages, ORIGIN);
  const rows = await store.all();
  const statusByUrl = new Map(rows.filter((r) => r.httpStatus !== null).map((r) => [r.url, r.httpStatus!]));
  const siteWide = finalizeSiteWide(extracted, statusByUrl);
  const byPath = new Map(extracted.map((p) => [new URL(p.record.url).pathname, p]));

  console.log(`Crawled ${summary.fetched}, extracted ${extracted.length} HTML pages\n`);

  const page = (path: string): ExtractedPage => {
    const found = byPath.get(path);
    if (!found) throw new Error(`fixture page not extracted: ${path}`);
    return found;
  };

  // =========================================================================
  console.log('[1] AuditPage schema coverage — no field left undefined');
  const REQUIRED_FIELDS: Array<keyof AuditPageRecord> = [
    'url', 'urlHash', 'path', 'httpStatus', 'statusChain', 'contentType', 'renderMode', 'depth',
    'responseTimeMs', 'htmlSizeBytes', 'canonicalUrl', 'isSelfCanonical', 'isIndexable',
    'indexabilityReason', 'metaRobots', 'xRobotsTag', 'title', 'titleLength', 'metaDescription',
    'metaDescriptionLength', 'h1s', 'h2s', 'headingOutline', 'wordCount', 'textToHtmlRatio',
    'readabilityScore', 'langAttr', 'hreflang', 'contentHash', 'ogTags', 'twitterTags',
    'schemaTypes', 'schemaJson', 'schemaValid', 'schemaErrors', 'imagesTotal', 'imagesMissingAlt',
    'imagesOversized', 'internalLinksOut', 'externalLinksOut', 'internalLinksIn', 'brokenLinksOut',
    'nofollowLinksOut', 'isOrphan', 'questionHeadings', 'hasFaqSection', 'hasFaqSchema',
    'definitionBlocks', 'listBlocks', 'tableBlocks', 'answerReadyBlocks', 'citationPassages',
    'statisticsCount', 'hasAuthorByline', 'publishedAt', 'modifiedAt', 'pageScore', 'aeoScore',
    'geoScore', 'htmlSnapshotKey', 'screenshotKey',
  ];
  // Derived, not hardcoded: adding an AuditPage field without asserting it here
  // now fails the suite, which is the point.
  const actualFields = Object.keys(extracted[0]!.record).sort();
  const declaredFields = [...REQUIRED_FIELDS].sort() as string[];
  const missingFromTest = actualFields.filter((f) => !declaredFields.includes(f));
  const staleInTest = declaredFields.filter((f) => !actualFields.includes(f));
  assert('field list covers every record key', missingFromTest.length === 0, `not asserted: ${missingFromTest.join(', ')}`);
  assert('field list has no stale entries', staleInTest.length === 0, `no longer exist: ${staleInTest.join(', ')}`);
  console.log(`        ${actualFields.length} AuditPage fields verified`);

  const undefinedFields = new Set<string>();
  for (const p of extracted) {
    for (const field of REQUIRED_FIELDS) {
      if (p.record[field] === undefined) undefinedFields.add(field);
    }
  }
  assert('every field defined on every page', undefinedFields.size === 0, [...undefinedFields].join(', '));

  // Fields that must be non-null on a healthy 200 HTML page.
  const home = page('/');
  const MUST_BE_SET: Array<keyof AuditPageRecord> = [
    'url', 'urlHash', 'path', 'httpStatus', 'contentType', 'title', 'metaDescription',
    'canonicalUrl', 'langAttr', 'contentHash', 'readabilityScore', 'responseTimeMs',
  ];
  const nulls = MUST_BE_SET.filter((f) => home.record[f] === null);
  assert('homepage populates every nullable-but-expected field', nulls.length === 0, nulls.join(', '));
  assert('htmlSizeBytes measured', home.record.htmlSizeBytes > 1000, `${home.record.htmlSizeBytes}`);

  // =========================================================================
  console.log('\n[2] Metadata + OpenGraph');
  eq('title extracted', home.record.title, 'Ufuq Fixture Site — Home');
  eq('title length', home.record.titleLength, 'Ufuq Fixture Site — Home'.length);
  assert('meta description extracted', (home.record.metaDescription ?? '').startsWith('A deliberately broken'));
  eq('canonical resolved absolute', home.record.canonicalUrl, `${ORIGIN}/`);
  eq('self-canonical detected', home.record.isSelfCanonical, true);
  eq('lang attribute', home.record.langAttr, 'en');
  eq('charset detected', home.meta.charset, 'utf-8');
  eq('missing title is null, not empty string', page('/broken/no-title').record.title, null);
  eq('missing meta is null', page('/broken/no-meta').record.metaDescription, null);
  eq('missing lang is null', page('/broken/no-lang').record.langAttr, null);
  eq('non-self canonical detected', page('/broken/canonical-elsewhere').record.isSelfCanonical, false);
  eq('no canonical yields null, not false', page('/broken/no-canonical').record.isSelfCanonical, null);

  const ogDoc = parseDocument(
    '<html><head><meta property="og:title" content="OG Title"><meta property="og:image" content="/i.png">' +
      '<meta name="twitter:card" content="summary_large_image"><meta property="twitter:title" content="TW">' +
      '<link rel="alternate" hreflang="fr" href="/fr/"></head><body></body></html>',
    `${ORIGIN}/x`,
  );
  const ogMeta = extractMeta(ogDoc);
  eq('og:title parsed', ogMeta.ogTags.title, 'OG Title');
  eq('og:image resolved to absolute', ogMeta.ogTags.image, `${ORIGIN}/i.png`);
  eq('twitter:card via name', ogMeta.twitterTags.card, 'summary_large_image');
  eq('twitter tag via property also accepted', ogMeta.twitterTags.title, 'TW');
  eq('hreflang extracted', ogMeta.hreflang[0]?.lang, 'fr');
  eq('hreflang href resolved', ogMeta.hreflang[0]?.href, `${ORIGIN}/fr/`);
  eq('fixture homepage has no OG tags', home.record.ogTags.title, null);

  // =========================================================================
  console.log('\n[3] Indexability');
  eq('healthy page indexable', home.record.isIndexable, true);
  eq('meta noindex detected', page('/broken/noindex').record.isIndexable, false);
  eq('meta noindex reason', page('/broken/noindex').record.indexabilityReason, 'NOINDEX_META');
  eq('X-Robots-Tag noindex detected', page('/broken/noindex-header').record.isIndexable, false);
  eq('header noindex reason', page('/broken/noindex-header').record.indexabilityReason, 'X_ROBOTS');
  eq('canonicalised page not indexable', page('/broken/canonical-elsewhere').record.isIndexable, false);
  eq('canonicalised reason', page('/broken/canonical-elsewhere').record.indexabilityReason, 'CANONICALISED');

  // =========================================================================
  console.log('\n[4] Headings');
  eq('h1 extracted', home.record.h1s[0], 'Ufuq Fixture Site');
  eq('h2s extracted', home.record.h2s.length, 2);
  assert('outline preserves document order', home.record.headingOutline.every((h, i, a) => i === 0 || h.order > a[i - 1]!.order));
  eq('missing h1 yields empty array', page('/broken/no-h1').record.h1s.length, 0);
  eq('multiple h1s counted', page('/broken/multi-h1').headings.h1Count, 3);
  eq('broken hierarchy detected', page('/broken/skipped-heading').headings.hasBrokenHierarchy, true);
  eq('hierarchy violation is H2->H4', page('/broken/skipped-heading').headings.hierarchyViolations[0]?.to, 4);
  eq('healthy page hierarchy intact', home.headings.hasBrokenHierarchy, false);
  eq('page starting at H2 flagged', page('/broken/no-h1').headings.startsBelowH1, true);
  assert('question heading detection', isQuestionHeading('What is GEO?') && isQuestionHeading('How do I start'));
  assert('statement heading is not a question', !isQuestionHeading('Background and history'));
  eq('homepage question headings counted', home.record.questionHeadings, 2);

  // =========================================================================
  console.log('\n[5] Content, readability, duplicates');
  assert('word count excludes chrome', home.record.wordCount > 350 && home.record.wordCount < 600, `${home.record.wordCount}`);
  assert('thin page detected', page('/broken/thin').record.wordCount < 60, `${page('/broken/thin').record.wordCount}`);
  assert('text-to-html ratio in range', home.record.textToHtmlRatio > 0 && home.record.textToHtmlRatio < 1);
  eq('content hash is sha256 hex', home.record.contentHash.length, 64);
  assert('readability scored', home.record.readabilityScore !== null && home.record.readabilityScore! >= 0 && home.record.readabilityScore! <= 100);
  eq('sentences counted', home.content.sentenceCount > 0, true);

  eq('syllables: simple word', countSyllables('cat'), 1);
  eq('syllables: silent e', countSyllables('table'), 2);
  eq('syllables: multi', countSyllables('optimization'), 5);
  const easy = analyseReadability('The cat sat. The dog ran. We go home.');
  const hard = analyseReadability('Notwithstanding the aforementioned considerations, the implementation necessitates comprehensive architectural reconfiguration throughout.');
  assert('simple prose scores higher than dense prose', (easy.fleschReadingEase ?? 0) > (hard.fleschReadingEase ?? 100), `${easy.fleschReadingEase} vs ${hard.fleschReadingEase}`);
  eq('empty text yields null score', analyseReadability('').fleschReadingEase, null);
  assert('score clamped to 0-100', (hard.fleschReadingEase ?? -1) >= 0);

  const twinA = page('/broken/duplicate-a');
  const twinB = page('/broken/duplicate-b');
  eq('duplicate bodies share a content hash', twinA.record.contentHash, twinB.record.contentHash);
  assert('duplicate group detected', siteWide.duplicateContentGroups.some((g) => g.length === 2 && g.some((u) => u.endsWith('duplicate-a'))));
  assert('duplicate titles detected', siteWide.duplicateTitleGroups.length >= 1);
  assert('distinct pages do not collide', home.record.contentHash !== page('/good/about').record.contentHash);

  // =========================================================================
  console.log('\n[6] Images');
  eq('homepage image counted', home.record.imagesTotal, 1);
  eq('homepage image has alt', home.record.imagesMissingAlt, 0);
  const noAlt = page('/broken/missing-alt');
  eq('missing alt counted', noAlt.record.imagesMissingAlt, 3);
  eq('image with alt not counted as missing', noAlt.record.imagesTotal, 4);
  eq('missing dimensions counted', noAlt.images.imagesMissingDimensions, 4);
  const decorative = extractPage({
    url: `${ORIGIN}/d`, html: '<html><body><img src="/a.png" alt=""><img src="/b.png"></body></html>',
    httpStatus: 200, siteUrl: ORIGIN,
  });
  eq('alt="" is decorative, not missing', decorative.images.imagesDecorative, 1);
  eq('only the truly missing alt is counted', decorative.record.imagesMissingAlt, 1);

  // =========================================================================
  console.log('\n[7] Links');
  assert('internal links counted', home.record.internalLinksOut >= 20, `${home.record.internalLinksOut}`);
  eq('no external links on fixture homepage', home.record.externalLinksOut, 0);
  const linky = extractPage({
    url: `${ORIGIN}/l`,
    html: '<html><body><a href="/a">Real anchor text</a><a href="https://other.test/x">External</a>' +
          '<a href="/b" rel="nofollow">Nofollow</a><a href="/c">click here</a><a href="/d"><img src="/i.png" alt="Alt anchor"></a></body></html>',
    httpStatus: 200, siteUrl: ORIGIN,
  });
  eq('external link classified', linky.links.externalLinksOut, 1);
  eq('internal links classified', linky.links.internalLinksOut, 4);
  eq('nofollow counted', linky.record.nofollowLinksOut, 1);
  eq('generic anchor detected', linky.links.genericAnchorCount, 1);
  eq('image alt used as anchor text', linky.links.links[4]?.anchorText, 'Alt anchor');
  eq('unique targets deduped', linky.links.uniqueInternalTargets.length, 4);

  console.log('\n[8] Site-wide link graph');
  eq('homepage has inbound links', home.record.internalLinksIn > 0, true);
  eq('homepage is never an orphan', home.record.isOrphan, false);
  const orphanPage = page('/broken/noindex-header');
  eq('orphan has no inbound links', orphanPage.record.internalLinksIn, 0);
  eq('orphan flagged', orphanPage.record.isOrphan, true);
  assert('orphans reported site-wide', siteWide.orphanUrls.length >= 1, `${siteWide.orphanUrls.length}`);
  assert('broken internal link target found', siteWide.brokenLinkTargets.some((u) => u.endsWith('/status/404')));
  assert('linking page charged with the broken link', home.record.brokenLinksOut >= 1, `${home.record.brokenLinksOut}`);

  // =========================================================================
  console.log('\n[9] Structured data');
  assert('Organization schema found', home.record.schemaTypes.includes('Organization'));
  eq('schema valid', home.record.schemaValid, true);
  eq('no schema errors', home.record.schemaErrors.length, 0);
  eq('sameAs captured', home.schema.organization?.sameAs.length, 3);
  eq('org name parsed', home.schema.organization?.name, 'Ufuq Fixture');
  eq('page with no markup reports none', page('/broken/thin').record.schemaTypes.length, 0);

  const article = page('/geo/no-author');
  assert('Article type detected', article.record.schemaTypes.includes('Article'));
  assert('incomplete Article props reported', (article.schema.article?.missingProps.length ?? 0) >= 3,
    JSON.stringify(article.schema.article?.missingProps));
  assert('author absence detected', article.schema.article?.author == null);

  const badSchema = extractSchema(parseDocument(
    '<html><head><script type="application/ld+json">{ not json }</script>' +
      '<script type="application/ld+json">{"@type":"Thing"}</script></head><body></body></html>',
    `${ORIGIN}/s`,
  ));
  eq('invalid JSON reported', badSchema.hasInvalidJsonLd, true);
  eq('two schema errors', badSchema.errors.length, 2);
  assert('parse failure message', badSchema.errors[0]?.message.startsWith('Invalid JSON') ?? false);
  assert('missing @context reported', badSchema.errors.some((e) => e.message.includes('@context')));

  const graphSchema = extractSchema(parseDocument(
    '<html><head><script type="application/ld+json">{"@context":"https://schema.org","@graph":' +
      '[{"@type":"Organization","name":"G"},{"@type":"BreadcrumbList","itemListElement":[1,2,3]},' +
      '{"@type":"FAQPage","mainEntity":[1,2]}]}</script></head><body></body></html>',
    `${ORIGIN}/g`,
  ));
  assert('@graph unwrapped', graphSchema.schemaTypes.includes('Organization') && graphSchema.schemaTypes.includes('FAQPage'));
  eq('breadcrumb items counted', graphSchema.breadcrumbCount, 3);
  eq('faq questions counted', graphSchema.faqQuestionCount, 2);
  eq('graph block is valid', graphSchema.hasInvalidJsonLd, false);

  // =========================================================================
  console.log('\n[10] AEO signals');
  const noAnswer = page('/aeo/no-answer');
  eq('question in title, no question headings', noAnswer.record.questionHeadings, 0);
  eq('no FAQ section', noAnswer.record.hasFaqSection, false);
  eq('no FAQ schema', noAnswer.record.hasFaqSchema, false);
  assert('wall of text detected', noAnswer.aeo.longestSectionWords > 300, `${noAnswer.aeo.longestSectionWords}`);
  eq('no summary block', noAnswer.aeo.hasSummaryBlock, false);
  assert('answer blocks collected', noAnswer.aeo.answerReadyBlocks.length > 0);

  assert('self-contained passage accepted', isSelfContained('Generative engine optimization is the practice of...'));
  assert('pronoun-dependent passage rejected', !isSelfContained('It is the practice of optimizing content.'));
  assert('definition sentence detected', looksLikeDefinition('GEO is a discipline focused on AI visibility.'));
  assert('narrative sentence is not a definition', !looksLikeDefinition('We launched the product last spring.'));

  const rich = extractPage({
    url: `${ORIGIN}/rich`,
    html: '<html><body><h1>What is AEO?</h1><p>Answer engine optimization is the practice of structuring content so that AI answer engines can extract a correct, self-contained response without rewriting it.</p>' +
          '<h2>Key takeaways</h2><ul><li>One</li><li>Two</li></ul><h2>How does it work?</h2><p>According to research from Stanford, 62% of queries now return a generated answer in 2026.</p>' +
          '<table><tr><td>a</td></tr></table></body></html>',
    httpStatus: 200, siteUrl: ORIGIN,
  });
  assert('direct answer found', rich.aeo.directAnswer !== null);
  eq('answer is near the top', rich.aeo.answerOffsetWords, 0);
  eq('summary block detected', rich.aeo.hasSummaryBlock, true);
  eq('question headings counted', rich.record.questionHeadings, 1);
  eq('list blocks counted', rich.record.listBlocks, 1);
  eq('table blocks counted', rich.record.tableBlocks, 1);
  assert('definition detected', rich.record.definitionBlocks >= 1, `${rich.record.definitionBlocks}`);
  assert('citation passage detected', rich.record.citationPassages >= 1, `${rich.record.citationPassages}`);
  assert('statistics detected', rich.record.statisticsCount >= 2, `${rich.record.statisticsCount}`);

  // =========================================================================
  console.log('\n[11] GEO signals');
  eq('no byline on the unattributed article', article.record.hasAuthorByline, false);
  assert('stale content dated', article.geo.publishedAt !== null);
  assert('age computed in months', (article.geo.ageMonths ?? 0) > 60, `${article.geo.ageMonths}`);
  eq('organization schema flag', home.geo.hasOrganizationSchema, true);
  eq('sameAs counted', home.geo.sameAsCount, 3);

  const authored = extractPage({
    url: `${ORIGIN}/a`,
    html: '<html><body><span class="author"><a href="/team/jo">Jo Rivera</a></span><p>Body copy here.</p>' +
          '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","author":{"@type":"Person","name":"Jo Rivera"},"datePublished":"2026-06-01","dateModified":"2026-07-01","headline":"H","image":"/i.png"}</script></body></html>',
    httpStatus: 200, siteUrl: ORIGIN, now: new Date('2026-08-19T00:00:00Z'),
  });
  eq('byline detected', authored.geo.hasAuthorByline, true);
  eq('author name from schema', authored.geo.authorName, 'Jo Rivera');
  eq('author link detected', authored.geo.hasAuthorLink, true);
  eq('author schema flag', authored.geo.hasAuthorSchema, true);
  eq('complete Article has no missing props', authored.schema.article?.missingProps.length, 0);
  assert('fresh content age under 2 months', (authored.geo.ageMonths ?? 99) < 2, `${authored.geo.ageMonths}`);

  const bareByline = extractPage({
    url: `${ORIGIN}/b`, html: '<html><body><p>By Sam Okafor</p><p>Story text.</p></body></html>',
    httpStatus: 200, siteUrl: ORIGIN,
  });
  eq('unmarked byline still detected', bareByline.geo.authorName, 'Sam Okafor');

  // =========================================================================
  console.log('\n[12] Robustness');
  const empty = extractPage({ url: `${ORIGIN}/e`, html: '', httpStatus: 200, siteUrl: ORIGIN });
  eq('empty document does not throw', empty.record.wordCount, 0);
  eq('empty document title is null', empty.record.title, null);
  const malformed = extractPage({
    url: `${ORIGIN}/m`,
    html: '<html><body><p>Unclosed <b>bold <a href="/x">link</body>',
    httpStatus: 200, siteUrl: ORIGIN,
  });
  assert('malformed HTML still yields text', malformed.record.wordCount > 0, `${malformed.record.wordCount}`);
  eq('malformed HTML still yields links', malformed.links.internalLinksOut, 1);
  const scripted = extractPage({
    url: `${ORIGIN}/sc`,
    html: '<html><body><script>var words = "one two three four five six seven";</script><style>.a{content:"x"}</style><p>Real words only.</p></body></html>',
    httpStatus: 200, siteUrl: ORIGIN,
  });
  eq('script and style text excluded from word count', scripted.record.wordCount, 3);
} finally {
  await server.close();
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
