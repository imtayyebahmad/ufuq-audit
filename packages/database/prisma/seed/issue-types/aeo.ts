import type { IssueTypeSeed } from './types.ts';

/**
 * AEO engine — 10 checks. Score bucket: AEO (15%).
 *
 * AEO asks a narrow question: if an answer engine reads this page, can it lift
 * a correct, self-contained answer out of it without rewriting? Every check
 * here is about extractability, not about ranking.
 */
export const AEO_CHECKS: IssueTypeSeed[] = [
  {
    key: 'aeo.answer.missing-direct',
    name: 'No direct answer to the page question',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'ERROR',
    weight: 8,
    effort: 'MEDIUM',
    description:
      'The page poses a question in its title or H1 but never states a concise answer in a single extractable passage.',
    whyItMatters:
      'Answer engines quote a contiguous passage. If the answer is spread across several paragraphs, the page is passed over for one that states it plainly.',
    howToFix:
      'Add a 40-60 word paragraph immediately after the heading that answers the question completely on its own, without pronouns referring back to earlier text.',
    thresholds: { idealAnswerWords: [40, 60] },
    aiPromptKey: 'aeo.direct-answer',
    tags: ['aeo', 'featured-snippet'],
  },
  {
    key: 'aeo.answer.buried',
    name: 'Answer is buried below the fold',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'ERROR',
    weight: 7,
    effort: 'MEDIUM',
    description: 'The answer appears only after the first 200 words of main content.',
    whyItMatters:
      'Extraction weights early content heavily. Long preambles push the answer out of the window models actually read closely.',
    howToFix:
      'Move the answer directly under the H1 and relocate background, history, and context below it.',
    thresholds: { maxWordsBeforeAnswer: 200 },
    aiPromptKey: 'aeo.direct-answer',
    tags: ['aeo', 'structure'],
  },
  {
    key: 'aeo.answer.too-long',
    name: 'Answer passages are too long to quote',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'MEDIUM',
    description: 'Candidate answer paragraphs run well beyond 60 words with no clean break.',
    whyItMatters:
      'Overlong passages get truncated mid-thought or skipped for a competitor with a tighter formulation.',
    howToFix:
      'Lead with a 40-60 word answer, then continue the detail in following paragraphs.',
    thresholds: { maxAnswerWords: 60 },
    aiPromptKey: 'aeo.condense-answer',
    tags: ['aeo'],
  },
  {
    key: 'aeo.heading.no-questions',
    name: 'No question-form headings',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 6,
    effort: 'MEDIUM',
    description: 'No H2 or H3 on the page is phrased as a question.',
    whyItMatters:
      'Question headings match conversational queries almost verbatim and mark clean section boundaries for passage retrieval.',
    howToFix:
      'Rewrite section headings into the questions users actually ask, then answer each one immediately below.',
    thresholds: { minQuestionHeadingRatio: 0.2 },
    aiPromptKey: 'aeo.question-headings',
    tags: ['aeo', 'headings'],
  },
  {
    key: 'aeo.faq.section-missing',
    name: 'No FAQ section',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 5,
    effort: 'MEDIUM',
    description: 'A substantial informational page has no question-and-answer block.',
    whyItMatters:
      'An FAQ block covers the long tail of follow-up questions in the exact format answer engines prefer to consume.',
    howToFix:
      'Add 4-8 real user questions with concise standalone answers, and mark them up with FAQPage JSON-LD.',
    aiPromptKey: 'aeo.faq-generate',
    tags: ['aeo', 'faq'],
  },
  {
    key: 'aeo.definition.missing',
    name: 'Key term is never defined',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'MEDIUM',
    description:
      'The page centres on a term or concept without an explicit "X is ..." definition sentence.',
    whyItMatters:
      'Definition sentences are the highest-frequency extraction pattern for "what is" queries, which dominate informational search.',
    howToFix:
      'Add one sentence in the form "<Term> is <definition>" near the top, using the exact term as the subject.',
    aiPromptKey: 'aeo.definition',
    tags: ['aeo', 'definitions'],
  },
  {
    key: 'aeo.structure.no-lists-or-tables',
    name: 'No lists or tables in long content',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 4,
    effort: 'MEDIUM',
    description: 'Content over 800 words contains no ordered list, unordered list, or table.',
    whyItMatters:
      'Steps, comparisons, and enumerations extract far more reliably from real list and table markup than from prose describing the same items.',
    howToFix:
      'Convert step sequences into <ol>, option sets into <ul>, and attribute comparisons into <table>.',
    thresholds: { minWordsForStructure: 800 },
    aiPromptKey: 'aeo.structure-content',
    tags: ['aeo', 'structure'],
  },
  {
    key: 'aeo.citation.unsourced-claims',
    name: 'Factual claims without sources',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 5,
    effort: 'HIGH',
    description: 'Statistics and factual assertions appear with no citation or outbound source link.',
    whyItMatters:
      'Answer engines prefer to cite pages that themselves cite verifiable sources. Unsourced numbers are treated as low-confidence and dropped.',
    howToFix:
      'Attribute each statistic to a named source with a date and an outbound link to the primary reference.',
    tags: ['aeo', 'eeat', 'citations'],
  },
  {
    key: 'aeo.content.wall-of-text',
    name: 'Wall-of-text formatting',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'WARNING',
    weight: 4,
    effort: 'MEDIUM',
    description: 'Long stretches of content run without a subheading, averaging over 300 words per section.',
    whyItMatters:
      'Passage retrieval needs boundaries. Undifferentiated blocks give the model no way to isolate the relevant span.',
    howToFix: 'Insert a descriptive subheading roughly every 150-300 words.',
    thresholds: { maxWordsPerSection: 300 },
    tags: ['aeo', 'structure'],
  },
  {
    key: 'aeo.summary.missing',
    name: 'No summary or key-takeaways block',
    category: 'AEO',
    engine: 'aeo',
    scope: 'PAGE',
    defaultSeverity: 'OPPORTUNITY',
    weight: 4,
    effort: 'MEDIUM',
    description: 'Long-form content has no TL;DR, summary, or key-takeaways section.',
    whyItMatters:
      'A summary block is a pre-compressed version of the page, which is exactly what a generative answer needs and what it would otherwise have to synthesise itself.',
    howToFix:
      'Add a "Key takeaways" list of 3-5 bullets near the top, each a complete standalone statement.',
    thresholds: { minWordsForSummary: 1200 },
    aiPromptKey: 'aeo.summary',
    tags: ['aeo', 'structure'],
  },
];
