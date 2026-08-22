import { CLAIM_CRAWL_URLS_SQL } from '../src/stores/prisma-crawl-store.ts';
import type { PrismaLike } from '../src/prisma-port.ts';

/**
 * In-memory stand-in for PrismaClient.
 *
 * ### What this does and does not prove
 *
 * It verifies the *logic* of the persistence layer: batching, idempotency,
 * derived-id linkage, status transitions, unique-constraint behaviour, and the
 * claim semantics the crawler depends on. It emulates the Postgres semantics
 * this code relies on (`skipDuplicates` against a unique index, `SKIP LOCKED`
 * excluding already-claimed rows).
 *
 * It does NOT prove the generated SQL is correct, that column types line up, or
 * that a migration applies. Only a live Postgres does that, and this repository
 * has no Docker daemon available. The gap is deliberate and narrow: everything
 * except the wire format is covered here.
 */

type Row = Record<string, unknown>;

export interface WriteStats {
  statements: number;
  rowsWritten: number;
  largestBatch: number;
}

function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    if (condition !== null && typeof condition === 'object' && !Array.isArray(condition)) {
      const clause = condition as Record<string, unknown>;
      if ('in' in clause) {
        if (!(clause['in'] as unknown[]).includes(row[key])) return false;
        continue;
      }
      if ('not' in clause) {
        if (row[key] === clause['not']) return false;
        continue;
      }
      if ('lt' in clause && !((row[key] as number) < (clause['lt'] as number))) return false;
      if ('gt' in clause && !((row[key] as number) > (clause['gt'] as number))) return false;
      continue;
    }
    if (row[key] !== condition) return false;
  }
  return true;
}

class FakeTable {
  readonly rows = new Map<string, Row>();
  readonly stats: WriteStats = { statements: 0, rowsWritten: 0, largestBatch: 0 };
  private sequence = 0;

  private readonly name: string;
  /** Composite unique constraints, mirroring @@unique in schema.prisma. */
  private readonly uniques: string[][];
  private readonly defaults: Row;

  constructor(name: string, uniques: string[][] = [], defaults: Row = {}) {
    this.name = name;
    this.uniques = uniques;
    this.defaults = defaults;
  }

  private uniqueKeys(row: Row): string[] {
    return this.uniques.map((fields) => `${fields.join('|')}::${fields.map((f) => String(row[f])).join('|')}`);
  }

  private violatesUnique(row: Row): boolean {
    if (row['id'] !== undefined && this.rows.has(String(row['id']))) return true;
    const candidates = new Set(this.uniqueKeys(row));
    for (const existing of this.rows.values()) {
      if (existing === row) continue;
      for (const key of this.uniqueKeys(existing)) {
        if (candidates.has(key)) return true;
      }
    }
    return false;
  }

  private hydrate(row: Row): Row {
    return {
      ...this.defaults,
      id: row['id'] ?? `${this.name}_${++this.sequence}`,
      createdAt: new Date(Date.now() + ++this.sequence),
      ...row,
    };
  }

  create(args: { data: Row }): Row {
    const row = this.hydrate(args.data);
    if (this.violatesUnique(row)) {
      throw new Error(`Unique constraint failed on ${this.name}`);
    }
    this.rows.set(String(row['id']), row);
    this.stats.statements++;
    this.stats.rowsWritten++;
    this.stats.largestBatch = Math.max(this.stats.largestBatch, 1);
    return { ...row };
  }

  createMany(args: { data: Row[]; skipDuplicates?: boolean }): { count: number } {
    this.stats.statements++;
    this.stats.largestBatch = Math.max(this.stats.largestBatch, args.data.length);

    let count = 0;
    for (const input of args.data) {
      const row = this.hydrate(input);
      if (this.violatesUnique(row)) {
        if (args.skipDuplicates) continue;
        throw new Error(`Unique constraint failed on ${this.name}`);
      }
      this.rows.set(String(row['id']), row);
      count++;
    }
    this.stats.rowsWritten += count;
    return { count };
  }

  findMany(args: { where?: Record<string, unknown>; orderBy?: Row | Row[]; take?: number; select?: Record<string, boolean> } = {}): Row[] {
    let result = [...this.rows.values()].filter((row) => matches(row, args.where));

    const orderBy = Array.isArray(args.orderBy) ? args.orderBy : args.orderBy ? [args.orderBy] : [];
    for (const clause of [...orderBy].reverse()) {
      const [field, direction] = Object.entries(clause)[0] ?? [];
      if (!field) continue;
      result.sort((a, b) => {
        const av = a[field] as never;
        const bv = b[field] as never;
        const cmp = av < bv ? -1 : av > bv ? 1 : 0;
        return direction === 'desc' ? -cmp : cmp;
      });
    }

    if (args.take !== undefined) result = result.slice(0, args.take);
    if (args.select) {
      const fields = Object.keys(args.select).filter((f) => args.select![f]);
      return result.map((row) => Object.fromEntries(fields.map((f) => [f, row[f]])));
    }
    return result.map((row) => ({ ...row }));
  }

  findUnique(args: { where: Record<string, unknown> }): Row | null {
    if (typeof args.where['id'] === 'string') {
      const row = this.rows.get(args.where['id']);
      return row ? { ...row } : null;
    }
    return this.findMany({ where: args.where })[0] ?? null;
  }

  update(args: { where: Record<string, unknown>; data: Row }): Row {
    const target = this.findUnique(args);
    if (!target) throw new Error(`Record to update not found in ${this.name}`);
    const row = this.rows.get(String(target['id']))!;
    Object.assign(row, args.data);
    this.stats.statements++;
    this.stats.rowsWritten++;
    return { ...row };
  }

  updateMany(args: { where: Record<string, unknown>; data: Row }): { count: number } {
    this.stats.statements++;
    let count = 0;
    for (const row of this.rows.values()) {
      if (!matches(row, args.where)) continue;
      Object.assign(row, args.data);
      count++;
    }
    this.stats.rowsWritten += count;
    return { count };
  }

  count(args: { where?: Record<string, unknown> } = {}): number {
    return [...this.rows.values()].filter((row) => matches(row, args.where)).length;
  }
}

function delegate(table: FakeTable) {
  return {
    create: async (args: { data: Row }) => table.create(args),
    createMany: async (args: { data: Row[]; skipDuplicates?: boolean }) => table.createMany(args),
    findMany: async (args?: Parameters<FakeTable['findMany']>[0]) => table.findMany(args ?? {}),
    findUnique: async (args: { where: Record<string, unknown> }) => table.findUnique(args),
    update: async (args: { where: Record<string, unknown>; data: Row }) => table.update(args),
    updateMany: async (args: { where: Record<string, unknown>; data: Row }) => table.updateMany(args),
    count: async (args?: { where?: Record<string, unknown> }) => table.count(args ?? {}),
  };
}

export class FakePrisma implements PrismaLike {
  readonly tables = {
    audit: new FakeTable('audit'),
    crawlJob: new FakeTable('crawlJob', [['auditId']]),
    crawlUrl: new FakeTable('crawlUrl', [['crawlJobId', 'urlHash']], {
      status: 'PENDING',
      isAllowedByRobots: true,
      attempts: 0,
      depth: 0,
    }),
    auditPage: new FakeTable('auditPage', [['auditId', 'urlHash'], ['crawlUrlId']]),
    auditIssue: new FakeTable('auditIssue', [['auditId', 'issueTypeKey']]),
    auditIssuePage: new FakeTable('auditIssuePage', [['issueId', 'pageId']]),
    issueType: new FakeTable('issueType', [['key']]),
    domain: new FakeTable('domain', [['projectId', 'hostname']]),
    gscIntegration: new FakeTable('gscIntegration', [['projectId']]),
    performanceMetrics: new FakeTable('performanceMetrics', [['auditId', 'urlHash', 'strategy', 'source']]),
    gscAnalytics: new FakeTable('gscAnalytics', [['gscIntegrationId', 'date', 'pageHash', 'query', 'country', 'device']]),
  };

  readonly audit = delegate(this.tables.audit);
  readonly crawlJob = delegate(this.tables.crawlJob);
  readonly crawlUrl = delegate(this.tables.crawlUrl);
  readonly auditPage = delegate(this.tables.auditPage);
  readonly auditIssue = delegate(this.tables.auditIssue);
  readonly auditIssuePage = delegate(this.tables.auditIssuePage);
  readonly issueType = delegate(this.tables.issueType);
  readonly domain = delegate(this.tables.domain);
  readonly gscIntegration = delegate(this.tables.gscIntegration);
  readonly performanceMetrics = delegate(this.tables.performanceMetrics);
  readonly gscAnalytics = delegate(this.tables.gscAnalytics);

  /** Rows currently "locked" by another transaction, for the SKIP LOCKED test. */
  readonly lockedIds = new Set<string>();
  rawQueries = 0;

  async $queryRawUnsafe<T = unknown>(sql: string, ...params: unknown[]): Promise<T[]> {
    this.rawQueries++;
    if (sql !== CLAIM_CRAWL_URLS_SQL) {
      throw new Error(`FakePrisma received an unrecognised raw query:\n${sql}`);
    }

    const [crawlJobId, limit] = params as [string, number];
    const candidates = [...this.tables.crawlUrl.rows.values()]
      .filter((row) => row['crawlJobId'] === crawlJobId && row['status'] === 'PENDING')
      // SKIP LOCKED: rows another transaction holds are passed over, not waited on.
      .filter((row) => !this.lockedIds.has(String(row['id'])))
      .sort((a, b) => {
        const key = (row: Row) => ((row['depth'] as number) < 0 ? 2147483647 : (row['depth'] as number));
        const byDepth = key(a) - key(b);
        if (byDepth !== 0) return byDepth;
        return Number(a['createdAt']) - Number(b['createdAt']);
      })
      .slice(0, limit);

    for (const row of candidates) row['status'] = 'IN_PROGRESS';
    return candidates.map((row) => ({ ...row })) as T[];
  }

  /** Aggregate write statistics across every table. */
  stats(): WriteStats & { perTable: Record<string, WriteStats> } {
    const perTable: Record<string, WriteStats> = {};
    let statements = 0;
    let rowsWritten = 0;
    let largestBatch = 0;
    for (const [name, table] of Object.entries(this.tables)) {
      perTable[name] = { ...table.stats };
      statements += table.stats.statements;
      rowsWritten += table.stats.rowsWritten;
      largestBatch = Math.max(largestBatch, table.stats.largestBatch);
    }
    return { statements, rowsWritten, largestBatch, perTable };
  }
}
