import { countWords, splitSentences } from './parse.ts';

/**
 * Flesch Reading Ease.
 *
 * Chosen over Flesch-Kincaid Grade because the 0-100 scale maps cleanly onto
 * the scoring engine, and because the `content.readability-poor` threshold is
 * expressed in Reading Ease terms.
 */

export interface ReadabilityExtract {
  fleschReadingEase: number | null;
  averageWordsPerSentence: number;
  averageSyllablesPerWord: number;
  wordCount: number;
  sentenceCount: number;
  syllableCount: number;
  /** Human-facing band for the report. */
  band: 'VERY_EASY' | 'EASY' | 'FAIRLY_EASY' | 'STANDARD' | 'FAIRLY_DIFFICULT' | 'DIFFICULT' | 'VERY_DIFFICULT' | null;
}

/**
 * Heuristic English syllable counter.
 *
 * Exact syllabification needs a pronunciation dictionary; this is the standard
 * vowel-group approximation, which is accurate enough that Reading Ease lands
 * within a couple of points of a dictionary implementation.
 */
export function countSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (clean.length === 0) return 0;
  if (clean.length <= 3) return 1;

  const trimmed = clean
    // Silent trailing -e, but keep -le which is its own syllable ("table").
    .replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '')
    .replace(/^y/, '');

  const groups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups?.length ?? 1);
}

export function analyseReadability(text: string): ReadabilityExtract {
  const sentences = splitSentences(text);
  const words = text.split(/\s+/).filter((w) => /[a-zA-Z]/.test(w));
  const wordCount = countWords(text);
  const sentenceCount = sentences.length;

  if (wordCount === 0 || sentenceCount === 0) {
    return {
      fleschReadingEase: null,
      averageWordsPerSentence: 0,
      averageSyllablesPerWord: 0,
      wordCount,
      sentenceCount,
      syllableCount: 0,
      band: null,
    };
  }

  const syllableCount = words.reduce((total, word) => total + countSyllables(word), 0);
  const wordsPerSentence = wordCount / sentenceCount;
  const syllablesPerWord = syllableCount / Math.max(1, words.length);

  // Flesch 1948. Clamped: the formula is unbounded and can exceed 100 or go
  // negative on degenerate input, which would break the 0-100 score contract.
  const raw = 206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord;
  const score = Math.max(0, Math.min(100, raw));

  return {
    fleschReadingEase: Math.round(score * 10) / 10,
    averageWordsPerSentence: Math.round(wordsPerSentence * 100) / 100,
    averageSyllablesPerWord: Math.round(syllablesPerWord * 100) / 100,
    wordCount,
    sentenceCount,
    syllableCount,
    band: bandFor(score),
  };
}

function bandFor(score: number): ReadabilityExtract['band'] {
  if (score >= 90) return 'VERY_EASY';
  if (score >= 80) return 'EASY';
  if (score >= 70) return 'FAIRLY_EASY';
  if (score >= 60) return 'STANDARD';
  if (score >= 50) return 'FAIRLY_DIFFICULT';
  if (score >= 30) return 'DIFFICULT';
  return 'VERY_DIFFICULT';
}
