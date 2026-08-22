/**
 * Seed shapes for the IssueType master catalog.
 *
 * Deliberately Prisma-free: this module is plain data so the catalog can be
 * validated against @ufuq/scoring without a database or a generated client.
 * Only `seed/index.ts` touches PrismaClient.
 */

export type IssueCategory =
  | 'TECHNICAL_SEO'
  | 'CONTENT_SEO'
  | 'INTERNAL_LINKS'
  | 'SCHEMA'
  | 'AEO'
  | 'GEO'
  | 'PERFORMANCE'
  | 'SECURITY';

export type ScoreCategory =
  | 'TECHNICAL_SEO'
  | 'CONTENT_SEO'
  | 'PERFORMANCE'
  | 'AEO'
  | 'GEO'
  | 'SECURITY';

export type IssueSeverity = 'CRITICAL' | 'ERROR' | 'WARNING' | 'OPPORTUNITY';
export type CheckScope = 'SITE' | 'PAGE';
export type EffortLevel = 'LOW' | 'MEDIUM' | 'HIGH';

/**
 * Engine -> score bucket. The two extra engines fold in:
 *   INTERNAL_LINKS -> TECHNICAL_SEO  (crawl-path health is a technical concern)
 *   SCHEMA         -> CONTENT_SEO    (markup describes content; entity-level
 *                                     schema checks live in the GEO engine)
 */
export const CATEGORY_TO_SCORE_CATEGORY: Record<IssueCategory, ScoreCategory> = {
  TECHNICAL_SEO: 'TECHNICAL_SEO',
  CONTENT_SEO: 'CONTENT_SEO',
  INTERNAL_LINKS: 'TECHNICAL_SEO',
  SCHEMA: 'CONTENT_SEO',
  AEO: 'AEO',
  GEO: 'GEO',
  PERFORMANCE: 'PERFORMANCE',
  SECURITY: 'SECURITY',
};

export interface IssueTypeSeed {
  /** Stable identity. Never renamed — historical audits join on this. */
  key: string;
  name: string;
  shortName?: string;
  category: IssueCategory;
  engine: 'technical' | 'content' | 'links' | 'schema' | 'performance' | 'aeo' | 'geo' | 'security';
  scope: CheckScope;
  defaultSeverity: IssueSeverity;
  /** Relative importance inside the score bucket, 1-10. */
  weight: number;
  effort: EffortLevel;
  description: string;
  whyItMatters: string;
  howToFix: string;
  /** Tunable rule inputs. Rules must read these, never hardcode. */
  thresholds?: Record<string, unknown>;
  /** Prompt template in @ufuq/ai. Absent = deterministic fix, no LLM needed. */
  aiPromptKey?: string;
  isPremium?: boolean;
  tags?: string[];
}

/** Derived score bucket for a seed row. */
export function scoreCategoryOf(seed: IssueTypeSeed): ScoreCategory {
  return CATEGORY_TO_SCORE_CATEGORY[seed.category];
}
