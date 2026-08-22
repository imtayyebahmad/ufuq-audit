/** Subscription tiers. Prisma-free data so the seed stays testable. */
export interface PlanSeed {
  key: string;
  name: string;
  tier: 'FREE' | 'STARTER' | 'PRO' | 'AGENCY' | 'ENTERPRISE';
  sortOrder: number;
  isPublic: boolean;
  priceMonthlyCents: number;
  priceYearlyCents: number;
  maxProjects: number;
  maxPagesPerAudit: number;
  maxAuditsPerMonth: number;
  maxScheduledAudits: number;
  maxTeamMembers: number;
  aiFixesPerMonth: number;
  historyRetentionDays: number;
  crawlConcurrency: number;
  jsRenderingEnabled: boolean;
  whiteLabelEnabled: boolean;
  apiAccessEnabled: boolean;
  gscEnabled: boolean;
  scheduledEnabled: boolean;
  features: string[];
}

export const PLANS: PlanSeed[] = [
  {
    key: 'free',
    name: 'Free',
    tier: 'FREE',
    sortOrder: 0,
    isPublic: true,
    priceMonthlyCents: 0,
    priceYearlyCents: 0,
    maxProjects: 1,
    maxPagesPerAudit: 25,
    maxAuditsPerMonth: 3,
    maxScheduledAudits: 0,
    maxTeamMembers: 1,
    aiFixesPerMonth: 5,
    historyRetentionDays: 30,
    crawlConcurrency: 2,
    jsRenderingEnabled: false,
    whiteLabelEnabled: false,
    apiAccessEnabled: false,
    gscEnabled: false,
    scheduledEnabled: false,
    features: ['Ufuq Score', 'All 80 checks', 'AEO + GEO dashboards'],
  },
  {
    key: 'starter',
    name: 'Starter',
    tier: 'STARTER',
    sortOrder: 1,
    isPublic: true,
    priceMonthlyCents: 2900,
    priceYearlyCents: 29000,
    maxProjects: 3,
    maxPagesPerAudit: 500,
    maxAuditsPerMonth: 30,
    maxScheduledAudits: 3,
    maxTeamMembers: 2,
    aiFixesPerMonth: 200,
    historyRetentionDays: 90,
    crawlConcurrency: 4,
    jsRenderingEnabled: false,
    whiteLabelEnabled: false,
    apiAccessEnabled: false,
    gscEnabled: true,
    scheduledEnabled: true,
    features: ['Everything in Free', 'Search Console', 'Weekly scheduled audits', 'PDF export'],
  },
  {
    key: 'pro',
    name: 'Pro',
    tier: 'PRO',
    sortOrder: 2,
    isPublic: true,
    priceMonthlyCents: 7900,
    priceYearlyCents: 79000,
    maxProjects: 10,
    maxPagesPerAudit: 5000,
    maxAuditsPerMonth: 150,
    maxScheduledAudits: 10,
    maxTeamMembers: 5,
    aiFixesPerMonth: 1500,
    historyRetentionDays: 365,
    crawlConcurrency: 8,
    jsRenderingEnabled: true,
    whiteLabelEnabled: false,
    apiAccessEnabled: true,
    gscEnabled: true,
    scheduledEnabled: true,
    features: ['Everything in Starter', 'JavaScript rendering', 'API access', 'Daily audits'],
  },
  {
    key: 'agency',
    name: 'Agency',
    tier: 'AGENCY',
    sortOrder: 3,
    isPublic: true,
    priceMonthlyCents: 19900,
    priceYearlyCents: 199000,
    maxProjects: 50,
    maxPagesPerAudit: 25000,
    maxAuditsPerMonth: 750,
    maxScheduledAudits: 50,
    maxTeamMembers: 20,
    aiFixesPerMonth: 10000,
    historyRetentionDays: 730,
    crawlConcurrency: 16,
    jsRenderingEnabled: true,
    whiteLabelEnabled: true,
    apiAccessEnabled: true,
    gscEnabled: true,
    scheduledEnabled: true,
    features: ['Everything in Pro', 'White-label reports', '20 seats', 'Priority queue'],
  },
];
