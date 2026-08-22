import { buildDemoAudit } from './demo-audit';
import { getPrisma, isDatabaseConfigured } from './db';

export interface BotAccessRow {
  agent: string;
  allowed: boolean | null; // null = no verdict recorded (robots.txt didn't mention it)
}

export interface EntityChecklistItem {
  label: string;
  passed: boolean;
  recommendation: string;
  /** Present only for items with a matching AI fix template (see lib/ai-fix.ts). */
  aiPromptKey?: string;
}

export interface GeoOverview {
  source: 'DATABASE' | 'MOCK';
  fallbackReason?: string;
  domain: string;
  score: number;
  bots: BotAccessRow[];
  checklist: EntityChecklistItem[];
}

/** DB-column name -> display label for the AI crawler access matrix. */
const BOT_COLUMNS: Array<{ field: string; agent: string }> = [
  { field: 'gptBotAllowed', agent: 'GPTBot' },
  { field: 'claudeBotAllowed', agent: 'ClaudeBot' },
  { field: 'anthropicAiAllowed', agent: 'anthropic-ai' },
  { field: 'perplexityBotAllowed', agent: 'PerplexityBot' },
  { field: 'oaiSearchBotAllowed', agent: 'OAI-SearchBot' },
  { field: 'chatGptUserAllowed', agent: 'ChatGPT-User' },
  { field: 'claudeWebAllowed', agent: 'Claude-Web' },
  { field: 'googleExtendedAllowed', agent: 'Google-Extended' },
  { field: 'ccBotAllowed', agent: 'CCBot' },
  { field: 'bingbotAllowed', agent: 'Bingbot' },
  { field: 'applebotExtendedAllowed', agent: 'Applebot-Extended' },
  { field: 'metaExternalAgentAllowed', agent: 'Meta-ExternalAgent' },
];

export async function getGeoOverview(auditId: string, projectId: string): Promise<GeoOverview> {
  if (isDatabaseConfigured()) {
    try {
      const prisma = await getPrisma();
      if (prisma) {
        const audit = await prisma.audit.findUnique({
          where: { id: auditId },
          select: { startUrl: true, domain: { select: { hostname: true } }, geoAnalysis: true },
        });

        if (audit?.geoAnalysis) {
          const g = audit.geoAnalysis as Record<string, unknown>;
          const domain = audit.domain?.hostname ?? new URL(audit.startUrl).hostname;
          return {
            source: 'DATABASE',
            domain,
            score: g.score as number,
            bots: BOT_COLUMNS.map(({ field, agent }) => ({ agent, allowed: (g[field] as boolean | null) ?? null })),
            checklist: buildChecklist(g),
          };
        }
      }
    } catch (err) {
      console.error('[geo-data] Database lookup failed, falling back to mock:', err instanceof Error ? err.message : err);
      return buildMockGeo(err instanceof Error ? err.message : 'Database query failed');
    }
    return buildMockGeo(`No GEO analysis found for audit "${auditId}"`);
  }

  return buildMockGeo('DATABASE_URL is not configured in this environment');
}

function buildChecklist(g: Record<string, unknown>): EntityChecklistItem[] {
  return [
    {
      label: 'llms.txt present',
      passed: Boolean(g.llmsTxtPresent),
      recommendation: 'Publish a /llms.txt summarizing what the site is and linking its most authoritative pages.',
      aiPromptKey: 'geo.llms-txt',
    },
    {
      label: 'Organization / WebSite schema',
      passed: Boolean(g.organizationSchema) && Boolean(g.websiteSchema),
      recommendation: 'Add Organization and WebSite JSON-LD so answer engines can resolve the brand as a distinct entity.',
      aiPromptKey: 'geo.organization-schema',
    },
    {
      label: 'sameAs entity links',
      passed: ((g.sameAsLinksCount as number) ?? 0) > 0,
      recommendation: 'Link the Organization schema\'s sameAs to official social/Wikidata/Crunchbase profiles.',
      aiPromptKey: 'geo.organization-schema',
    },
    {
      label: 'Author bylines & bios',
      passed: ((g.authorBioCoverage as number) ?? 0) >= 0.5,
      recommendation: 'Add a named author with a short bio to every substantive article — a first-party expertise signal.',
    },
    {
      label: 'Content freshness',
      passed: ((g.freshnessScore as number) ?? 0) >= 0.6,
      recommendation: 'Show a visible "last updated" date and refresh stale pages — freshness is a trust signal for AI answers.',
    },
  ];
}

function buildMockGeo(fallbackReason: string): GeoOverview {
  const demo = buildDemoAudit();

  return {
    source: 'MOCK',
    fallbackReason,
    domain: demo.domain,
    score: demo.result.categories.GEO.score ?? 0,
    bots: [
      { agent: 'GPTBot', allowed: false },
      { agent: 'ClaudeBot', allowed: true },
      { agent: 'anthropic-ai', allowed: true },
      { agent: 'PerplexityBot', allowed: true },
      { agent: 'OAI-SearchBot', allowed: true },
      { agent: 'ChatGPT-User', allowed: true },
      { agent: 'Claude-Web', allowed: true },
      { agent: 'Google-Extended', allowed: false },
      { agent: 'CCBot', allowed: true },
      { agent: 'Bingbot', allowed: true },
      { agent: 'Applebot-Extended', allowed: true },
      { agent: 'Meta-ExternalAgent', allowed: null },
    ],
    checklist: buildChecklist({
      llmsTxtPresent: false,
      organizationSchema: false,
      websiteSchema: false,
      sameAsLinksCount: 0,
      authorBioCoverage: 0.33, // (128-86)/128, matching geo.eeat.author-missing's failure count
      freshnessScore: 0.63, // (128-47)/128, matching geo.freshness.stale's failure count
    }),
  };
}
