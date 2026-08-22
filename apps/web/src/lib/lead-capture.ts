import { createHash } from 'node:crypto';
import { headers } from 'next/headers';
import { getPrisma, isDatabaseConfigured } from './db';

export interface LeadCaptureInput {
  email: string;
  url: string;
  domain: string;
  quickScore: number;
  source: string;
}

export interface LeadCaptureResult {
  saved: boolean;
  reason?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class InvalidLeadInputError extends Error {}

async function hashedIp(): Promise<string | null> {
  const h = await headers();
  const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip');
  if (!ip) return null;
  return createHash('sha256').update(ip).digest('hex');
}

/**
 * Persists a lead, or — if there's no database in this environment, or the
 * write fails — logs it in a structured, recoverable form instead of
 * silently dropping it. A lead capture is the one write in this app where
 * "fall back to a mock" would mean losing a real prospect's email.
 */
export async function captureLead(input: LeadCaptureInput): Promise<LeadCaptureResult> {
  if (!EMAIL_RE.test(input.email)) {
    throw new InvalidLeadInputError('Enter a valid email address.');
  }

  const ipHash = await hashedIp();
  const h = await headers();
  const referrer = h.get('referer');
  const userAgent = h.get('user-agent');

  if (isDatabaseConfigured()) {
    try {
      const prisma = await getPrisma();
      if (prisma) {
        await prisma.leadCapture.create({
          data: {
            email: input.email,
            url: input.url,
            domain: input.domain,
            quickScore: input.quickScore,
            source: input.source,
            ipHash,
            referrer,
            userAgent,
          },
        });
        return { saved: true };
      }
    } catch (err) {
      console.error('[lead-capture] Failed to persist lead, logging instead:', err instanceof Error ? err.message : err);
    }
  }

  console.log('[lead-capture:FALLBACK]', JSON.stringify({ ...input, ipHash, referrer, userAgent, capturedAt: new Date().toISOString() }));
  return {
    saved: false,
    reason: isDatabaseConfigured() ? 'Database write failed — logged instead.' : 'DATABASE_URL is not configured in this environment — logged instead.',
  };
}
