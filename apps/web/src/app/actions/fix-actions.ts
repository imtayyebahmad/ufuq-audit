'use server';

import { generateFix, type FixContext, type FixResult } from '@/lib/ai-fix';

/**
 * Server Action backing the "Generate Fix" button (components/issues/fix-panel.tsx).
 * Thin wrapper so the fix-generation logic itself stays a plain, directly
 * testable function in lib/ai-fix.ts.
 */
export async function generateFixAction(ctx: FixContext): Promise<FixResult> {
  return generateFix(ctx);
}
