import { isQuestionHeading } from '../extractors/headings.ts';
import {
  fail,
  NOT_APPLICABLE,
  numericThreshold,
  PASS,
  withIndexableHtml,
  type Rule,
  type SiteContext,
} from './types.ts';
import type { ExtractedPage } from '../extractors/page.ts';

/**
 * AEO engine — 10 rules.
 *
 * Every rule here asks one question: can an answer engine lift a correct,
 * self-contained answer out of this page without rewriting it? None of them are
 * about ranking — a page can rank first and still be unquotable.
 */

/** Enough prose to be an informational page worth analysing for answers. */
function isInformational(page: ExtractedPage, minWords = 250): boolean {
  return page.record.wordCount >= minWords;
}

/** The page poses a question in its title or H1. */
function posesQuestion(page: ExtractedPage): boolean {
  const title = page.record.title ?? '';
  const h1 = page.record.h1s[0] ?? '';
  return isQuestionHeading(title) || isQuestionHeading(h1);
}

export const AEO_RULES: Rule[] = [
  {
    key: 'aeo.answer.missing-direct',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        // Only pages that actually ask something owe a direct answer.
        if (!posesQuestion(page)) return NOT_APPLICABLE;
        return page.aeo.directAnswer !== null
          ? PASS
          : fail({
              found: 'no concise self-contained passage',
              candidates: page.aeo.answerReadyBlocks.length,
            });
      }),
  },

  {
    key: 'aeo.answer.buried',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        if (!posesQuestion(page)) return NOT_APPLICABLE;
        const offset = page.aeo.answerOffsetWords;
        // No answer at all is aeo.answer.missing-direct, not a burial.
        if (offset === null) return NOT_APPLICABLE;
        const max = numericThreshold(site, 'aeo.answer.buried', 'maxWordsBeforeAnswer', 200);
        return offset <= max ? PASS : fail({ found: offset, max });
      }),
  },

  {
    key: 'aeo.answer.too-long',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        const blocks = page.aeo.answerReadyBlocks;
        if (blocks.length === 0) return NOT_APPLICABLE;
        const max = numericThreshold(site, 'aeo.answer.too-long', 'maxAnswerWords', 60);
        // The lead passage is the one an engine will try to quote.
        const lead = blocks[0]!;
        return lead.wordCount <= max ? PASS : fail({ found: lead.wordCount, max, heading: lead.heading });
      }),
  },

  {
    key: 'aeo.heading.no-questions',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        if (!isInformational(page)) return NOT_APPLICABLE;
        const candidates = page.headings.outline.filter((h) => h.level === 2 || h.level === 3);
        if (candidates.length === 0) return NOT_APPLICABLE;
        const min = numericThreshold(site, 'aeo.heading.no-questions', 'minQuestionHeadingRatio', 0.2);
        return page.headings.questionHeadingRatio >= min
          ? PASS
          : fail({ found: Math.round(page.headings.questionHeadingRatio * 100) / 100, min, questionHeadings: page.record.questionHeadings });
      }),
  },

  {
    key: 'aeo.faq.section-missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        if (!isInformational(page, 400)) return NOT_APPLICABLE;
        return page.record.hasFaqSection ? PASS : fail({ found: 'no question-and-answer block' });
      }),
  },

  {
    key: 'aeo.definition.missing',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        // Definitions are expected where the page is explaining a concept.
        if (!posesQuestion(page) && !isInformational(page, 400)) return NOT_APPLICABLE;
        return page.record.definitionBlocks > 0
          ? PASS
          : fail({ found: 0, expected: 'at least one "<Term> is ..." sentence' });
      }),
  },

  {
    key: 'aeo.structure.no-lists-or-tables',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        const min = numericThreshold(site, 'aeo.structure.no-lists-or-tables', 'minWordsForStructure', 800);
        if (page.record.wordCount < min) return NOT_APPLICABLE;
        const structures = page.record.listBlocks + page.record.tableBlocks;
        return structures > 0 ? PASS : fail({ found: 0, wordCount: page.record.wordCount });
      }),
  },

  {
    key: 'aeo.citation.unsourced-claims',
    scope: 'PAGE',
    evaluate: (unit) =>
      withIndexableHtml(unit, (page) => {
        // Only pages making factual claims can fail to source them.
        if (page.record.statisticsCount === 0) return NOT_APPLICABLE;
        return page.record.citationPassages > 0
          ? PASS
          : fail({ statistics: page.record.statisticsCount, citations: 0 });
      }),
  },

  {
    key: 'aeo.content.wall-of-text',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        if (!isInformational(page)) return NOT_APPLICABLE;
        const max = numericThreshold(site, 'aeo.content.wall-of-text', 'maxWordsPerSection', 300);
        return page.aeo.longestSectionWords <= max
          ? PASS
          : fail({ longestSection: page.aeo.longestSectionWords, max });
      }),
  },

  {
    key: 'aeo.summary.missing',
    scope: 'PAGE',
    evaluate: (unit, site) =>
      withIndexableHtml(unit, (page) => {
        const min = numericThreshold(site, 'aeo.summary.missing', 'minWordsForSummary', 1200);
        if (page.record.wordCount < min) return NOT_APPLICABLE;
        return page.aeo.hasSummaryBlock ? PASS : fail({ wordCount: page.record.wordCount, min });
      }),
  },
];

export type { SiteContext };
