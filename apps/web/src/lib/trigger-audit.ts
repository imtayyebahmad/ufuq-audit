/**
 * Shared "start an audit" logic, used by both the Server Action
 * (app/actions/audit-actions.ts, progressive-enhancement form submit) and the
 * REST route (app/api/audits/route.ts, for polling clients and future
 * external callers). One function, two entry points — not one wrapping the
 * other, since a Server Action and a Route Handler have genuinely different
 * callers.
 *
 * Enqueuing a real crawl needs `bullmq` (not installed in this app — a queue
 * producer is a small, separate dependency from the consumer logic already
 * built in @ufuq/worker) and a reachable Redis. Neither exists in this dev
 * environment, so this degrades to a clearly-labelled simulation rather than
 * either crashing or silently pretending to crawl a site with no worker on
 * the other end. The moment `REDIS_URL` is set and `bullmq` is installed
 * here, this same code path enqueues a real `audit.run` job — see
 * apps/worker/src/queues/topology.ts for the payload shape it targets.
 */

export interface TriggerAuditInput {
  startUrl: string;
  projectId?: string;
  domainId?: string;
}

export interface TriggerAuditResult {
  auditId: string;
  projectId: string;
  /** True only if a real job was enqueued on a real queue. */
  queued: boolean;
  message: string;
}

export class InvalidAuditInputError extends Error {}

function validateStartUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new InvalidAuditInputError('Enter a URL to audit.');

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new InvalidAuditInputError('Enter a full URL, including https://');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new InvalidAuditInputError('Only http:// and https:// URLs can be audited.');
  }
  return url.toString();
}

export async function triggerAudit(input: TriggerAuditInput): Promise<TriggerAuditResult> {
  const startUrl = validateStartUrl(input.startUrl);
  // Placeholder tenancy: Step 1 has no project-provisioning UI yet (that is
  // the free-audit-widget's job in Phase 5's lead-capture flow), so an ad-hoc
  // audit is scoped to a fixed placeholder project rather than inventing one.
  const projectId = input.projectId ?? 'adhoc';
  const domainId = input.domainId ?? 'adhoc';

  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    return {
      auditId: 'demo',
      projectId,
      queued: false,
      message: 'REDIS_URL is not configured in this environment, so audits cannot be queued yet. Showing the sample dashboard instead.',
    };
  }

  try {
    // Dynamic import: `bullmq` is a real dependency of @ufuq/worker but is not
    // installed in apps/web. This throws MODULE_NOT_FOUND until it is, which
    // is caught below and reported honestly rather than crashing the request.
    const { Queue } = await import(/* webpackIgnore: true */ 'bullmq');
    const queue = new Queue('audit', { connection: { url: redisUrl } });
    try {
      const job = await queue.add(
        'audit.run',
        { projectId, domainId, startUrl, trigger: 'API' },
        { jobId: `audit.run:${startUrl}:${Date.now()}` },
      );
      return { auditId: job.id ?? 'unknown', projectId, queued: true, message: 'Audit queued.' };
    } finally {
      await queue.close();
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      auditId: 'demo',
      projectId,
      queued: false,
      message: `Could not enqueue a real audit (${reason}). Showing the sample dashboard instead.`,
    };
  }
}
