/**
 * Idempotent seed runner.
 *
 *   pnpm --filter @ufuq/database db:seed
 *
 * Safe to re-run on production: everything upserts by natural key, and rows
 * that disappear from the catalog are deactivated rather than deleted, because
 * historical AuditIssue rows still reference them.
 */
import { PrismaClient } from '@prisma/client';
import { ISSUE_TYPES, EXPECTED_CHECK_COUNT, CATEGORY_TO_SCORE_CATEGORY } from './issue-types/index.ts';
import { PLANS } from './plans.seed.ts';

const prisma = new PrismaClient();

async function seedPlans() {
  for (const plan of PLANS) {
    const { key, features, ...rest } = plan;
    await prisma.plan.upsert({
      where: { key },
      create: { key, features, ...rest },
      update: { features, ...rest },
    });
  }
  console.log(`  plans:       ${PLANS.length} upserted`);
}

async function seedIssueTypes() {
  // Fail fast: a miscounted catalog means a rule file was not wired into the
  // barrel, and the audit would silently run fewer checks than advertised.
  if (ISSUE_TYPES.length !== EXPECTED_CHECK_COUNT) {
    throw new Error(
      `Catalog has ${ISSUE_TYPES.length} checks, expected ${EXPECTED_CHECK_COUNT}. ` +
        `Update EXPECTED_CHECK_COUNT if this growth is intentional.`,
    );
  }

  const keys = new Set<string>();
  for (const seed of ISSUE_TYPES) {
    if (keys.has(seed.key)) throw new Error(`Duplicate IssueType key: ${seed.key}`);
    keys.add(seed.key);
  }

  for (const seed of ISSUE_TYPES) {
    const data = {
      name: seed.name,
      shortName: seed.shortName ?? null,
      category: seed.category,
      scoreCategory: CATEGORY_TO_SCORE_CATEGORY[seed.category],
      engine: seed.engine,
      scope: seed.scope,
      defaultSeverity: seed.defaultSeverity,
      weight: seed.weight,
      effort: seed.effort,
      description: seed.description,
      whyItMatters: seed.whyItMatters,
      howToFix: seed.howToFix,
      thresholds: seed.thresholds ?? undefined,
      aiPromptKey: seed.aiPromptKey ?? null,
      isPremium: seed.isPremium ?? false,
      tags: seed.tags ?? [],
      isActive: true,
    };

    await prisma.issueType.upsert({
      where: { key: seed.key },
      create: { key: seed.key, ...data },
      // checkVersion increments so rules can detect a definition change.
      update: { ...data, checkVersion: { increment: 1 } },
    });
  }

  // Retire anything no longer in the catalog without breaking old audits.
  const retired = await prisma.issueType.updateMany({
    where: { key: { notIn: [...keys] }, isActive: true },
    data: { isActive: false },
  });

  console.log(`  issueTypes:  ${ISSUE_TYPES.length} upserted, ${retired.count} retired`);
}

async function main() {
  console.log('Seeding UfuqAudit...');
  await seedPlans();
  await seedIssueTypes();
  console.log('Seed complete.');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
