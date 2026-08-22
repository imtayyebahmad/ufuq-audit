import { buildDemoAudit, FAILURE_PROFILE, PAGES_CRAWLED } from './demo-audit';
import { getPrisma, isDatabaseConfigured } from './db';

export interface QuestionMatrixRow {
  question: string;
  covered: boolean;
  pageUrl?: string;
  gapNote?: string;
}

export interface AeoOverview {
  source: 'DATABASE' | 'MOCK';
  fallbackReason?: string;
  domain: string;
  score: number;
  subScores: {
    answerReadiness: number;
    questionCoverage: number;
    /** Cross-pulled from GeoAnalysis — entity clarity is scored once, in the GEO bucket, but it directly affects whether an answer engine can attribute an extracted answer to this site. */
    entityClarity: number;
    citationReadiness: number;
  };
  questions: QuestionMatrixRow[];
}

/** A ratio field may be persisted as 0-1 or already as 0-100; normalize defensively. */
function pct(v: number | null | undefined): number {
  if (v == null) return 0;
  const n = v <= 1 ? v * 100 : v;
  return Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;
}

export async function getAeoOverview(auditId: string, projectId: string): Promise<AeoOverview> {
  if (isDatabaseConfigured()) {
    try {
      const prisma = await getPrisma();
      if (prisma) {
        const audit = await prisma.audit.findUnique({
          where: { id: auditId },
          select: {
            startUrl: true,
            domain: { select: { hostname: true } },
            aeoAnalysis: true,
            geoAnalysis: { select: { entityClarityScore: true } },
          },
        });

        if (audit?.aeoAnalysis) {
          const a = audit.aeoAnalysis;
          const domain = audit.domain?.hostname ?? new URL(audit.startUrl).hostname;
          const topQuestions = (a.topQuestionsCovered as QuestionMatrixRow[] | null) ?? [];
          const gaps = (a.contentGaps as QuestionMatrixRow[] | null) ?? [];
          return {
            source: 'DATABASE',
            domain,
            score: a.score,
            subScores: {
              answerReadiness: pct(a.directAnswerCoverage),
              questionCoverage: pct((a.questionHeadingRatio + a.faqCoverageRatio) / 2),
              entityClarity: audit.geoAnalysis?.entityClarityScore ?? 0,
              citationReadiness: a.citationReadiness,
            },
            questions: [...topQuestions, ...gaps],
          };
        }
      }
    } catch (err) {
      console.error('[aeo-data] Database lookup failed, falling back to mock:', err instanceof Error ? err.message : err);
      return buildMockAeo(err instanceof Error ? err.message : 'Database query failed');
    }
    return buildMockAeo(`No AEO analysis found for audit "${auditId}"`);
  }

  return buildMockAeo('DATABASE_URL is not configured in this environment');
}

function buildMockAeo(fallbackReason: string): AeoOverview {
  const demo = buildDemoAudit();

  // Derived from the same FAILURE_PROFILE the Overview dashboard's AEO
  // category score comes from, so the two views never silently disagree.
  const withDirectAnswer = PAGES_CRAWLED - (FAILURE_PROFILE['aeo.answer.missing-direct'] ?? 0);
  const withQuestionHeadings = PAGES_CRAWLED - (FAILURE_PROFILE['aeo.heading.no-questions'] ?? 0);
  const withFaqSection = PAGES_CRAWLED - (FAILURE_PROFILE['aeo.faq.section-missing'] ?? 0);
  const withAuthorByline = PAGES_CRAWLED - (FAILURE_PROFILE['geo.eeat.author-missing'] ?? 0);

  const questions: QuestionMatrixRow[] = [
    { question: `What is ${demo.domain}?`, covered: false, gapNote: 'No page states this directly in an extractable passage.' },
    { question: 'How do I return an item?', covered: true, pageUrl: `https://${demo.domain}/returns` },
    { question: 'What shipping options are available?', covered: false, gapNote: 'Answer exists but is buried below 200 words of preamble.' },
    { question: `Is ${demo.domain} a legitimate business?`, covered: false, gapNote: 'No author bio, sameAs links, or trust signals found.' },
    { question: 'How much does shipping cost?', covered: true, pageUrl: `https://${demo.domain}/shipping` },
    { question: 'What is your return policy?', covered: false, gapNote: 'Policy exists as prose, not in question/answer form.' },
    { question: 'Do you ship internationally?', covered: false, gapNote: 'No page addresses this at all — a content gap, not just formatting.' },
  ];

  return {
    source: 'MOCK',
    fallbackReason,
    domain: demo.domain,
    score: demo.result.categories.AEO.score ?? 0,
    subScores: {
      answerReadiness: pct(withDirectAnswer / PAGES_CRAWLED),
      questionCoverage: pct((withQuestionHeadings / PAGES_CRAWLED + withFaqSection / PAGES_CRAWLED) / 2),
      entityClarity: pct(withAuthorByline / PAGES_CRAWLED),
      citationReadiness: 34, // no single catalog check maps to this yet — illustrative only
    },
    questions,
  };
}
