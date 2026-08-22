import { normalizeText, type PageDocument } from './parse.ts';

/** Heading outline extraction — the backbone of both hierarchy and AEO checks. */

export interface HeadingNode {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  /** Document order, 0-based. */
  order: number;
  /** True when the text reads as a question. */
  isQuestion: boolean;
}

export interface HeadingsExtract {
  outline: HeadingNode[];
  h1s: string[];
  h2s: string[];
  h1Count: number;
  totalHeadings: number;
  /** H2/H3 phrased as questions, over all H2/H3. Feeds aeo.heading.no-questions. */
  questionHeadingCount: number;
  questionHeadingRatio: number;
  /** Levels jump by more than one, e.g. H2 -> H4. */
  hasBrokenHierarchy: boolean;
  hierarchyViolations: Array<{ from: number; to: number; order: number }>;
  /** Document does not begin at H1. */
  startsBelowH1: boolean;
}

const QUESTION_WORDS =
  /^(what|why|how|when|where|who|whom|whose|which|can|do|does|did|is|are|was|were|should|would|could|will|shall|may|might|has|have|had|am)\b/i;

/** A heading is a question if it is punctuated as one or opens with a question word. */
export function isQuestionHeading(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.endsWith('?')) return true;
  return QUESTION_WORDS.test(trimmed);
}

export function extractHeadings(doc: PageDocument): HeadingsExtract {
  const outline: HeadingNode[] = [];

  doc.$('h1, h2, h3, h4, h5, h6').each((index, el) => {
    const tag = (el as { tagName?: string }).tagName ?? '';
    const level = Number.parseInt(tag.replace(/^h/i, ''), 10) as HeadingNode['level'];
    const text = normalizeText(doc.$(el).text());
    // Empty headings are layout artefacts, not outline entries.
    if (!text) return;
    outline.push({ level, text, order: index, isQuestion: isQuestionHeading(text) });
  });

  const h1s = outline.filter((h) => h.level === 1).map((h) => h.text);
  const h2s = outline.filter((h) => h.level === 2).map((h) => h.text);

  const questionCandidates = outline.filter((h) => h.level === 2 || h.level === 3);
  const questionHeadingCount = questionCandidates.filter((h) => h.isQuestion).length;

  const hierarchyViolations: HeadingsExtract['hierarchyViolations'] = [];
  for (let i = 1; i < outline.length; i++) {
    const previous = outline[i - 1]!;
    const current = outline[i]!;
    // Descending more than one level at a time breaks the outline; ascending
    // any distance is legitimate (closing several nested sections at once).
    if (current.level > previous.level + 1) {
      hierarchyViolations.push({ from: previous.level, to: current.level, order: current.order });
    }
  }

  return {
    outline,
    h1s,
    h2s,
    h1Count: h1s.length,
    totalHeadings: outline.length,
    questionHeadingCount,
    questionHeadingRatio: questionCandidates.length === 0 ? 0 : questionHeadingCount / questionCandidates.length,
    hasBrokenHierarchy: hierarchyViolations.length > 0,
    hierarchyViolations,
    startsBelowH1: outline.length > 0 && outline[0]!.level !== 1,
  };
}
