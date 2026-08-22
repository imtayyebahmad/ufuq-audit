/**
 * The narrow slice of PrismaClient this package actually uses.
 *
 * Depending on an interface rather than the generated client is what lets the
 * persistence layer be contract-tested without a live database. The real
 * `PrismaClient` satisfies it structurally; so does the in-memory fake in
 * `test/fake-prisma.ts`.
 */

export interface CreateManyArgs<T> {
  data: T[];
  skipDuplicates?: boolean;
}

export interface Delegate<Row> {
  createMany(args: CreateManyArgs<Record<string, unknown>>): Promise<{ count: number }>;
  findMany(args?: {
    where?: Record<string, unknown>;
    orderBy?: Record<string, unknown> | Record<string, unknown>[];
    take?: number;
    select?: Record<string, boolean>;
  }): Promise<Row[]>;
  findUnique(args: { where: Record<string, unknown> }): Promise<Row | null>;
  update(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<Row>;
  updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
  count(args?: { where?: Record<string, unknown> }): Promise<number>;
  create(args: { data: Record<string, unknown> }): Promise<Row>;
}

export interface PrismaLike {
  audit: Delegate<Record<string, unknown>>;
  crawlJob: Delegate<Record<string, unknown>>;
  crawlUrl: Delegate<Record<string, unknown>>;
  auditPage: Delegate<Record<string, unknown>>;
  auditIssue: Delegate<Record<string, unknown>>;
  auditIssuePage: Delegate<Record<string, unknown>>;
  issueType: Delegate<Record<string, unknown>>;
  domain: Delegate<Record<string, unknown>>;
  gscIntegration: Delegate<Record<string, unknown>>;
  performanceMetrics: Delegate<Record<string, unknown>>;
  gscAnalytics: Delegate<Record<string, unknown>>;
  /**
   * Parameterised raw query. Used only for the claim statement, which needs
   * `FOR UPDATE SKIP LOCKED` — an isolation primitive Prisma's query builder
   * cannot express. Parameters are bound, never interpolated.
   */
  $queryRawUnsafe<T = unknown>(sql: string, ...params: unknown[]): Promise<T[]>;
}
