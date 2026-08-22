'use server';

import { runQuickScan, type QuickScanResult } from '@/lib/quick-scan';
import { captureLead, InvalidLeadInputError } from '@/lib/lead-capture';
import { triggerAudit, InvalidAuditInputError } from '@/lib/trigger-audit';

export async function runQuickScanAction(rawUrl: string): Promise<QuickScanResult> {
  return runQuickScan(rawUrl);
}

export interface UnlockReportInput {
  email: string;
  url: string;
  quickScore: number;
}

export interface UnlockReportResult {
  auditId: string;
  projectId: string;
  leadSaved: boolean;
  error?: string;
}

/**
 * The "Unlock Full Report" submit — captures the lead (best-effort, never
 * blocks on it) then starts the same audit flow as the plain intake form
 * (lib/trigger-audit.ts), so the quick-scan widget and the full-audit form
 * land the visitor on the same dashboard either way.
 */
export async function unlockFullReportAction(input: UnlockReportInput): Promise<UnlockReportResult> {
  let domain: string;
  try {
    domain = new URL(input.url).hostname;
  } catch {
    return { auditId: '', projectId: '', leadSaved: false, error: 'Invalid URL.' };
  }

  let leadSaved = false;
  try {
    const result = await captureLead({ email: input.email, url: input.url, domain, quickScore: input.quickScore, source: 'widget' });
    leadSaved = result.saved;
  } catch (err) {
    if (err instanceof InvalidLeadInputError) {
      return { auditId: '', projectId: '', leadSaved: false, error: err.message };
    }
    // Lead capture failing entirely shouldn't block the visitor from seeing their report.
    console.error('[unlockFullReportAction] Lead capture threw unexpectedly:', err instanceof Error ? err.message : err);
  }

  try {
    const audit = await triggerAudit({ startUrl: input.url });
    return { auditId: audit.auditId, projectId: audit.projectId, leadSaved };
  } catch (err) {
    const message = err instanceof InvalidAuditInputError ? err.message : 'Could not start the full audit.';
    return { auditId: '', projectId: '', leadSaved, error: message };
  }
}
