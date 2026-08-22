import { AEO_CHECKS } from './aeo.ts';
import { CONTENT_CHECKS } from './content.ts';
import { GEO_CHECKS } from './geo.ts';
import { LINK_CHECKS } from './links.ts';
import { PERFORMANCE_CHECKS } from './performance.ts';
import { SCHEMA_CHECKS } from './schema.ts';
import { SECURITY_CHECKS } from './security.ts';
import { TECHNICAL_CHECKS } from './technical.ts';
import { CATEGORY_TO_SCORE_CATEGORY, type IssueTypeSeed, type ScoreCategory } from './types.ts';

export * from './types.ts';
export {
  AEO_CHECKS,
  CONTENT_CHECKS,
  GEO_CHECKS,
  LINK_CHECKS,
  PERFORMANCE_CHECKS,
  SCHEMA_CHECKS,
  SECURITY_CHECKS,
  TECHNICAL_CHECKS,
};

/** The MVP catalog: 80 checks across 8 engines and 6 score buckets. */
export const ISSUE_TYPES: IssueTypeSeed[] = [
  ...TECHNICAL_CHECKS, // 16
  ...CONTENT_CHECKS, // 15
  ...LINK_CHECKS, //  6
  ...SCHEMA_CHECKS, //  7
  ...PERFORMANCE_CHECKS, //  6
  ...AEO_CHECKS, // 10
  ...GEO_CHECKS, // 12
  ...SECURITY_CHECKS, //  8
];

export const EXPECTED_CHECK_COUNT = 80;

/** Group the catalog by score bucket. */
export function byScoreCategory(): Record<ScoreCategory, IssueTypeSeed[]> {
  const out: Record<ScoreCategory, IssueTypeSeed[]> = {
    TECHNICAL_SEO: [],
    CONTENT_SEO: [],
    PERFORMANCE: [],
    AEO: [],
    GEO: [],
    SECURITY: [],
  };
  for (const seed of ISSUE_TYPES) out[CATEGORY_TO_SCORE_CATEGORY[seed.category]].push(seed);
  return out;
}
