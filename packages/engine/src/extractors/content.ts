import { createHash } from 'node:crypto';
import type { Cheerio } from 'cheerio';
import type { AnyNode } from 'domhandler';
import {
  BOILERPLATE_SELECTORS,
  countWords,
  MAIN_CONTENT_SELECTORS,
  NON_CONTENT_SELECTORS,
  normalizeText,
  splitSentences,
  type PageDocument,
} from './parse.ts';

/**
 * Main-content extraction.
 *
 * Everything downstream depends on isolating the page's own words from its
 * chrome. Counting nav and footer text would let a site with a large mega-menu
 * pass `content.thin` on boilerplate alone, and would make every page on the
 * site look like a near-duplicate of every other.
 */

export interface ContentExtract {
  /** Boilerplate-stripped visible text. */
  mainText: string;
  /** All visible body text, chrome included — used for the ratio only. */
  fullText: string;
  wordCount: number;
  characterCount: number;
  sentenceCount: number;
  paragraphCount: number;
  textToHtmlRatio: number;
  /** sha256 of the normalised main text, for duplicate detection. */
  contentHash: string;
  /** Which selector found the content region, or null if we fell back to body. */
  contentSelector: string | null;
  listBlocks: number;
  tableBlocks: number;
  /** Longest run of words with no intervening heading. */
  longestSectionWords: number;
  averageSectionWords: number;
}

export function extractContent(doc: PageDocument): ContentExtract {
  const { $ } = doc;

  // Work on a clone: extractors that run later still need the intact tree.
  const $clone = $.load(doc.parseHtml);
  $clone(NON_CONTENT_SELECTORS).remove();

  const fullText = normalizeText($clone('body').text());

  let contentSelector: string | null = null;
  // Widened to Cheerio<AnyNode>: `candidate` below comes from a dynamic
  // selector string, which cheerio's typings can't narrow to Element the way
  // the literal 'body' selector is narrowed.
  let $region: Cheerio<AnyNode> = $clone('body');
  for (const selector of MAIN_CONTENT_SELECTORS) {
    const candidate = $clone(selector).first();
    if (candidate.length > 0 && normalizeText(candidate.text()).length > 0) {
      contentSelector = selector;
      $region = candidate;
      break;
    }
  }

  // Without a semantic main region, strip known chrome from the body instead.
  if (contentSelector === null) {
    $clone(BOILERPLATE_SELECTORS).remove();
    $region = $clone('body');
  }

  const mainText = normalizeText($region.text());
  const wordCount = countWords(mainText);
  const htmlSize = doc.htmlSizeBytes || 1;

  const paragraphs = $region.find('p').length;
  const listBlocks = $region.find('ul, ol, dl').length;
  const tableBlocks = $region.find('table').length;

  const sections = measureSections(doc);

  return {
    mainText,
    fullText,
    wordCount,
    characterCount: mainText.length,
    sentenceCount: splitSentences(mainText).length,
    paragraphCount: paragraphs,
    textToHtmlRatio: Buffer.byteLength(mainText, 'utf8') / htmlSize,
    // Lowercased and whitespace-normalised so trivial formatting differences do
    // not hide a genuine duplicate.
    contentHash: createHash('sha256').update(mainText.toLowerCase(), 'utf8').digest('hex'),
    contentSelector,
    listBlocks,
    tableBlocks,
    longestSectionWords: sections.longest,
    averageSectionWords: sections.average,
  };
}

/**
 * Words between consecutive headings.
 *
 * Long unbroken runs are what `aeo.content.wall-of-text` reports: passage
 * retrieval needs boundaries, and an undifferentiated block gives a model no
 * way to isolate the relevant span.
 */
function measureSections(doc: PageDocument): { longest: number; average: number } {
  const $clone = doc.$.load(doc.parseHtml);
  $clone(NON_CONTENT_SELECTORS).remove();
  $clone(BOILERPLATE_SELECTORS).remove();

  const body = $clone('body');
  const sections: number[] = [];
  let current = 0;

  body.find('*').each((_, el) => {
    const tag = (el as { tagName?: string }).tagName?.toLowerCase() ?? '';
    if (/^h[1-6]$/.test(tag)) {
      sections.push(current);
      current = 0;
      return;
    }
    if (tag === 'p' || tag === 'li' || tag === 'td' || tag === 'blockquote') {
      current += countWords(normalizeText($clone(el).text()));
    }
  });
  sections.push(current);

  const nonEmpty = sections.filter((n) => n > 0);
  if (nonEmpty.length === 0) return { longest: 0, average: 0 };
  return {
    longest: Math.max(...nonEmpty),
    average: nonEmpty.reduce((a, b) => a + b, 0) / nonEmpty.length,
  };
}
