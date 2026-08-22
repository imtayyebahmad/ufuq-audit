import { isSameSite } from '../crawler/normalize.ts';
import { countWords, normalizeText, splitSentences, type PageDocument } from './parse.ts';
import type { ContentExtract } from './content.ts';
import type { HeadingsExtract } from './headings.ts';
import type { SchemaExtract } from './schema-org.ts';

/**
 * AEO signals — can an answer engine lift a correct, self-contained answer out
 * of this page without rewriting it?
 *
 * Every measure here is about extractability, not ranking. The distinction
 * matters: a page can rank first and still be unquotable.
 */

export interface AnswerBlock {
  /** Heading the answer sits under, or null for the page-level answer. */
  heading: string | null;
  text: string;
  wordCount: number;
  /** Position in main content, in words from the start. */
  offsetWords: number;
  /** Within the 40-60 word band that extracts cleanly. */
  isConcise: boolean;
  /** No leading pronoun or connective depending on earlier text. */
  isSelfContained: boolean;
}

export interface AeoSignals {
  questionHeadings: number;
  questionHeadingRatio: number;
  hasFaqSection: boolean;
  hasFaqSchema: boolean;
  faqQuestionCount: number;
  definitionBlocks: number;
  listBlocks: number;
  tableBlocks: number;
  answerReadyBlocks: AnswerBlock[];
  /** Best page-level answer, if one exists. */
  directAnswer: AnswerBlock | null;
  /** Words before the first usable answer. High values bury the answer. */
  answerOffsetWords: number | null;
  hasSummaryBlock: boolean;
  citationPassages: number;
  statisticsCount: number;
  outboundAuthorityLinks: number;
  /** Longest run of words with no heading — wall-of-text detector. */
  longestSectionWords: number;
}

/** Openers that make a passage depend on text above it. */
const DEPENDENT_OPENERS =
  /^(it|this|that|these|those|they|he|she|such|however|therefore|thus|moreover|furthermore|additionally|also|but|and|so|then|here|there)\b/i;

const DEFINITION_PATTERNS = [
  /\b\w[\w\s-]{2,40}\s+is\s+(?:a|an|the)\s+/i,
  /\b\w[\w\s-]{2,40}\s+refers\s+to\s+/i,
  /\b\w[\w\s-]{2,40}\s+means\s+/i,
  /\b\w[\w\s-]{2,40}\s+are\s+(?:a|an|the)\s+/i,
  /\b\w[\w\s-]{2,40}\s+is\s+defined\s+as\s+/i,
];

const SUMMARY_HEADINGS = /\b(tl;?dr|key takeaways?|summary|in short|at a glance|quick answer|the short answer)\b/i;

/** Numbers that read as evidence: percentages, money, counts, years, ratios. */
const STATISTIC_PATTERN =
  /(\d+(?:\.\d+)?\s?%|\$\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]{2,}\b|\b\d+(?:\.\d+)?\s?(?:x|times|million|billion|thousand|bn|m|k)\b|\b(?:19|20)\d{2}\b)/gi;

const CITATION_MARKERS =
  /\b(according to|research (?:by|from)|study (?:by|from)|survey (?:by|from)|report (?:by|from)|data from|as reported by|source:|cited (?:by|in)|found that|per the)\b/i;

export function isSelfContained(text: string): boolean {
  return !DEPENDENT_OPENERS.test(text.trim());
}

export function looksLikeDefinition(text: string): boolean {
  return DEFINITION_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Candidate answer passages: the first paragraph under each heading, plus the
 * first paragraph of the page.
 *
 * Answer engines quote a contiguous passage, so the unit of analysis is the
 * paragraph, not the section.
 */
function collectAnswerBlocks(doc: PageDocument): AnswerBlock[] {
  const { $ } = doc;
  const blocks: AnswerBlock[] = [];
  let currentHeading: string | null = null;
  let seenParagraphForHeading = false;
  let wordsSoFar = 0;

  $('body').find('h1, h2, h3, h4, h5, h6, p').each((_, el) => {
    const tag = (el as { tagName?: string }).tagName?.toLowerCase() ?? '';
    if (/^h[1-6]$/.test(tag)) {
      currentHeading = normalizeText($(el).text()) || null;
      seenParagraphForHeading = false;
      return;
    }

    const text = normalizeText($(el).text());
    const words = countWords(text);
    if (words === 0) return;

    if (!seenParagraphForHeading) {
      seenParagraphForHeading = true;
      blocks.push({
        heading: currentHeading,
        text,
        wordCount: words,
        offsetWords: wordsSoFar,
        // 40-60 words is the band that survives extraction intact: long enough
        // to be a complete answer, short enough not to be truncated.
        isConcise: words >= 20 && words <= 80,
        isSelfContained: isSelfContained(text),
      });
    }
    wordsSoFar += words;
  });

  return blocks;
}

export function extractAeoSignals(
  doc: PageDocument,
  headings: HeadingsExtract,
  content: ContentExtract,
  schema: SchemaExtract,
): AeoSignals {
  const answerBlocks = collectAnswerBlocks(doc);

  // A usable direct answer is concise, self-contained, and near the top.
  const usable = answerBlocks.filter((b) => b.isConcise && b.isSelfContained);
  const directAnswer = usable[0] ?? null;

  const sentences = splitSentences(content.mainText);
  const definitionBlocks = sentences.filter(looksLikeDefinition).length;

  const hasFaqSection =
    schema.faqQuestionCount > 0 ||
    headings.outline.filter((h) => h.isQuestion).length >= 3 ||
    /\b(frequently asked questions|faqs?)\b/i.test(content.mainText.slice(0, 4000));

  const statisticsCount = (content.mainText.match(STATISTIC_PATTERN) ?? []).length;
  const citationPassages = sentences.filter((s) => CITATION_MARKERS.test(s)).length;

  let outboundAuthorityLinks = 0;
  doc.$('a[href]').each((_, el) => {
    const href = doc.$(el).attr('href');
    if (!href) return;
    try {
      const target = new URL(href, doc.baseUrl);
      if (target.protocol !== 'http:' && target.protocol !== 'https:') return;
      if (!isSameSite(target.toString(), doc.url)) outboundAuthorityLinks++;
    } catch {
      /* unparsable href — already counted as broken elsewhere */
    }
  });

  return {
    questionHeadings: headings.questionHeadingCount,
    questionHeadingRatio: headings.questionHeadingRatio,
    hasFaqSection,
    hasFaqSchema: schema.faqQuestionCount > 0,
    faqQuestionCount: schema.faqQuestionCount,
    definitionBlocks,
    listBlocks: content.listBlocks,
    tableBlocks: content.tableBlocks,
    answerReadyBlocks: answerBlocks,
    directAnswer,
    answerOffsetWords: directAnswer ? directAnswer.offsetWords : null,
    hasSummaryBlock: headings.outline.some((h) => SUMMARY_HEADINGS.test(h.text)),
    citationPassages,
    statisticsCount,
    outboundAuthorityLinks,
    longestSectionWords: content.longestSectionWords,
  };
}
