'use server';

import { randomBytes, createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { getPrisma, isDatabaseConfigured } from '@/lib/db';

export interface UpdateSettingsInput {
  projectId: string;
  maxPages: number;
  maxDepth: number;
  renderJs: boolean;
  scheduleActive: boolean;
  frequency: 'WEEKLY' | 'MONTHLY';
  notifyEmails: string; // comma-separated, as typed in the form
  webhookUrl: string;
}

export interface UpdateSettingsResult {
  saved: boolean;
  message: string;
}

export async function updateProjectSettingsAction(input: UpdateSettingsInput): Promise<UpdateSettingsResult> {
  const notifyEmails = input.notifyEmails.split(',').map((e) => e.trim()).filter(Boolean);

  if (!isDatabaseConfigured()) {
    return { saved: false, message: 'DATABASE_URL is not configured in this environment — settings cannot be persisted. This is a preview of the form only.' };
  }

  try {
    const prisma = await getPrisma();
    if (!prisma) return { saved: false, message: 'Database client is unavailable — settings were not saved.' };

    await prisma.project.update({
      where: { id: input.projectId },
      data: { crawlConfig: { maxPages: input.maxPages, maxDepth: input.maxDepth, renderJs: input.renderJs } },
    });

    const existing = await prisma.scheduledAudit.findFirst({ where: { projectId: input.projectId } });
    const scheduleData = {
      frequency: input.frequency,
      isActive: input.scheduleActive,
      notifyEmails,
      webhookUrl: input.webhookUrl || null,
    };
    if (existing) {
      await prisma.scheduledAudit.update({ where: { id: existing.id }, data: scheduleData });
    } else {
      await prisma.scheduledAudit.create({ data: { projectId: input.projectId, name: 'Automated audit', ...scheduleData } });
    }

    revalidatePath(`/projects/${input.projectId}/settings`);
    return { saved: true, message: 'Settings saved.' };
  } catch (err) {
    console.error('[updateProjectSettingsAction] Failed:', err instanceof Error ? err.message : err);
    return { saved: false, message: 'Could not save settings — see server logs.' };
  }
}

export interface GenerateApiKeyResult {
  rawKey: string;
  prefix: string;
  persisted: boolean;
  message: string;
}

/**
 * Generates a real API key (crypto-random, never stored in plaintext) and
 * returns it exactly once — the standard "copy this now, we can't show it
 * again" pattern. Persistence needs the project's organizationId, so it's
 * only possible on the DATABASE path.
 */
export async function generateApiKeyAction(projectId: string): Promise<GenerateApiKeyResult> {
  const raw = randomBytes(24).toString('base64url');
  const prefix = `ufq_live_${raw.slice(0, 8)}`;
  const rawKey = `${prefix}_${raw.slice(8)}`;
  const keyHash = createHash('sha256').update(rawKey).digest('hex');

  if (!isDatabaseConfigured()) {
    return { rawKey, prefix, persisted: false, message: 'DATABASE_URL is not configured — this key was generated but not saved. Copy it now.' };
  }

  try {
    const prisma = await getPrisma();
    if (!prisma) return { rawKey, prefix, persisted: false, message: 'Database client is unavailable — this key was not saved. Copy it now.' };

    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { organizationId: true } });
    if (!project) return { rawKey, prefix, persisted: false, message: `No project found with id "${projectId}" — this key was not saved. Copy it now.` };

    await prisma.apiKey.create({ data: { organizationId: project.organizationId, name: 'Generated key', keyHash, prefix } });
    revalidatePath(`/projects/${projectId}/settings`);
    return { rawKey, prefix, persisted: true, message: 'Key saved. Copy it now — it will not be shown again.' };
  } catch (err) {
    console.error('[generateApiKeyAction] Failed:', err instanceof Error ? err.message : err);
    return { rawKey, prefix, persisted: false, message: 'Could not save this key — copy it now, then regenerate later.' };
  }
}
