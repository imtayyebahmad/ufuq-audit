import { getPrisma, isDatabaseConfigured } from './db';

export interface DomainRow {
  id: string;
  hostname: string;
  isPrimary: boolean;
  verifiedAt: string | null;
}

export interface ScheduleRow {
  id: string;
  frequency: string;
  isActive: boolean;
  nextRunAt: string | null;
  notifyEmails: string[];
  webhookUrl: string | null;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ProjectSettingsView {
  source: 'DATABASE' | 'MOCK';
  fallbackReason?: string;
  projectId: string;
  projectName: string;
  domains: DomainRow[];
  crawlConfig: { maxPages: number; maxDepth: number; renderJs: boolean };
  schedule: ScheduleRow | null;
  apiKeys: ApiKeyRow[];
}

export async function getProjectSettings(projectId: string): Promise<ProjectSettingsView> {
  if (isDatabaseConfigured()) {
    try {
      const prisma = await getPrisma();
      if (prisma) {
        const project = await prisma.project.findUnique({
          where: { id: projectId },
          include: { domains: true, scheduledAudits: { take: 1, orderBy: { createdAt: 'desc' } } },
        });

        if (project) {
          const apiKeys = await prisma.apiKey.findMany({ where: { organizationId: project.organizationId } });
          const cfg = (project.crawlConfig as { maxPages?: number; maxDepth?: number; renderJs?: boolean } | null) ?? {};
          const schedule = project.scheduledAudits[0];

          return {
            source: 'DATABASE',
            projectId: project.id,
            projectName: project.name,
            domains: project.domains.map((d) => ({
              id: d.id, hostname: d.hostname, isPrimary: d.isPrimary,
              verifiedAt: d.verifiedAt?.toISOString() ?? null,
            })),
            crawlConfig: { maxPages: cfg.maxPages ?? 200, maxDepth: cfg.maxDepth ?? 5, renderJs: cfg.renderJs ?? true },
            schedule: schedule
              ? {
                  id: schedule.id, frequency: schedule.frequency, isActive: schedule.isActive,
                  nextRunAt: schedule.nextRunAt?.toISOString() ?? null,
                  notifyEmails: schedule.notifyEmails, webhookUrl: schedule.webhookUrl,
                }
              : null,
            apiKeys: apiKeys.map((k) => ({
              id: k.id, name: k.name, prefix: k.prefix,
              lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
              revokedAt: k.revokedAt?.toISOString() ?? null,
            })),
          };
        }
      }
    } catch (err) {
      console.error('[project-settings] Database lookup failed, falling back to mock:', err instanceof Error ? err.message : err);
      return buildMockSettings(projectId, err instanceof Error ? err.message : 'Database query failed');
    }
    return buildMockSettings(projectId, `No project found with id "${projectId}"`);
  }

  return buildMockSettings(projectId, 'DATABASE_URL is not configured in this environment');
}

function buildMockSettings(projectId: string, fallbackReason: string): ProjectSettingsView {
  return {
    source: 'MOCK',
    fallbackReason,
    projectId,
    projectName: projectId === 'adhoc' ? 'Ad-hoc audits' : projectId,
    domains: [{ id: 'mock-domain', hostname: 'example-store.com', isPrimary: true, verifiedAt: null }],
    crawlConfig: { maxPages: 200, maxDepth: 5, renderJs: true },
    schedule: {
      id: 'mock-schedule', frequency: 'WEEKLY', isActive: true,
      nextRunAt: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000).toISOString(),
      notifyEmails: [], webhookUrl: null,
    },
    apiKeys: [],
  };
}
