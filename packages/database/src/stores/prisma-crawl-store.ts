import type {
  CrawlCounts,
  CrawlStore,
  CrawlUrlPatch,
  CrawlUrlRecord,
  CrawlUrlStatus,
  NewCrawlUrl,
} from '../../../engine/src/crawler/store.ts';
import { crawlUrlId } from '../ids.ts';
import type { PrismaLike } from '../prisma-port.ts';

/**
 * Postgres-backed crawl frontier.
 *
 * Implements the same `CrawlStore` port as `InMemoryCrawlStore`, so the crawler
 * is unchanged — which is the whole reason the port exists. Everything the
 * crawler needs to resume after a crash lives in these rows.
 */

/**
 * Claim statement.
 *
 * `FOR UPDATE SKIP LOCKED` is the load-bearing clause. Without it, two workers
 * running the same audit both read the same PENDING rows and both fetch them:
 * duplicate requests against a customer's origin and duplicate `AuditPage`
 * writes. Prisma's query builder cannot express it, so this is the one place
 * the store drops to raw SQL. Parameters are bound ($1/$2), never interpolated.
 *
 * The ORDER BY mirrors `InMemoryCrawlStore.claim`: breadth-first, with
 * SITEMAP_DEPTH (-1, "no click path") sorted last rather than first.
 */
export const CLAIM_CRAWL_URLS_SQL = `
UPDATE "crawl_urls"
   SET "status" = 'IN_PROGRESS'::"CrawlUrlStatus"
 WHERE "id" IN (
   SELECT "id"
     FROM "crawl_urls"
    WHERE "crawlJobId" = $1
      AND "status" = 'PENDING'::"CrawlUrlStatus"
    ORDER BY CASE WHEN "depth" < 0 THEN 2147483647 ELSE "depth" END ASC,
             "createdAt" ASC
    LIMIT $2
      FOR UPDATE SKIP LOCKED
 )
RETURNING *`.trim();

type Row = Record<string, unknown>;

function toRecord(row: Row): CrawlUrlRecord {
  return {
    url: String(row['url']),
    urlHash: String(row['urlHash']),
    depth: Number(row['depth']),
    discoverySource: row['discoverySource'] as CrawlUrlRecord['discoverySource'],
    discoveredFromHash: (row['discoveredFromHash'] as string | null) ?? null,
    status: row['status'] as CrawlUrlStatus,
    isAllowedByRobots: Boolean(row['isAllowedByRobots']),
    httpStatus: (row['httpStatus'] as number | null) ?? null,
    contentType: (row['contentType'] as string | null) ?? null,
    contentLength: (row['contentLength'] as number | null) ?? null,
    responseTimeMs: (row['responseTimeMs'] as number | null) ?? null,
    redirectTarget: (row['redirectTarget'] as string | null) ?? null,
    redirectChain: (row['redirectChain'] as CrawlUrlRecord['redirectChain']) ?? null,
    errorMessage: (row['errorMessage'] as string | null) ?? null,
    attempts: Number(row['attempts'] ?? 0),
    fetchedAt: row['fetchedAt'] ? new Date(row['fetchedAt'] as string) : null,
  };
}

/** Postgres caps a statement at 65535 bind parameters; CrawlUrl has ~20 columns. */
const INSERT_BATCH = 1000;

export class PrismaCrawlStore implements CrawlStore {
  private readonly client: PrismaLike;
  private readonly crawlJobId: string;
  /** urlHash -> row id, so `discoveredFromId` never needs a lookup. */
  private readonly idFor: (urlHash: string) => string;

  constructor(client: PrismaLike, crawlJobId: string) {
    this.client = client;
    this.crawlJobId = crawlJobId;
    this.idFor = (urlHash: string) => crawlUrlId(crawlJobId, urlHash);
  }

  async enqueue(records: NewCrawlUrl[]): Promise<number> {
    if (records.length === 0) return 0;

    // Deduplicate within the batch first: createMany with skipDuplicates
    // handles collisions against existing rows, but a batch containing the
    // same hash twice still violates the unique index inside one statement.
    const byHash = new Map<string, NewCrawlUrl>();
    for (const record of records) {
      const existing = byHash.get(record.urlHash);
      if (!existing || (record.depth >= 0 && (existing.depth < 0 || record.depth < existing.depth))) {
        byHash.set(record.urlHash, record);
      }
    }
    const unique = [...byHash.values()];

    let created = 0;
    for (let i = 0; i < unique.length; i += INSERT_BATCH) {
      const slice = unique.slice(i, i + INSERT_BATCH);
      const result = await this.client.crawlUrl.createMany({
        data: slice.map((record) => ({
          id: this.idFor(record.urlHash),
          crawlJobId: this.crawlJobId,
          url: record.url,
          urlHash: record.urlHash,
          normalizedUrl: record.url,
          depth: record.depth,
          discoverySource: record.discoverySource,
          discoveredFromId: record.discoveredFromHash ? this.idFor(record.discoveredFromHash) : null,
          discoveredFromHash: record.discoveredFromHash,
          status: record.status ?? 'PENDING',
          isAllowedByRobots: record.isAllowedByRobots ?? true,
          attempts: 0,
        })),
        skipDuplicates: true,
      });
      created += result.count;
    }

    // Second pass: a URL already in the frontier may have just been reached by
    // a shorter click path. Only rows that actually improve are touched, so on
    // a typical batch (nearly all new URLs) this does no writes at all.
    if (created < unique.length) {
      await this.improveExisting(unique);
    }

    return created;
  }

  private async improveExisting(records: NewCrawlUrl[]): Promise<void> {
    const candidates = records.filter((r) => r.depth >= 0);
    if (candidates.length === 0) return;

    const existing = (await this.client.crawlUrl.findMany({
      where: { crawlJobId: this.crawlJobId, urlHash: { in: candidates.map((r) => r.urlHash) } },
      select: { urlHash: true, depth: true },
    })) as Array<{ urlHash: string; depth: number }>;

    const currentDepth = new Map(existing.map((row) => [row.urlHash, row.depth]));

    for (const record of candidates) {
      const current = currentDepth.get(record.urlHash);
      if (current === undefined) continue;
      if (!(current < 0 || record.depth < current)) continue;
      await this.client.crawlUrl.update({
        where: { id: this.idFor(record.urlHash) },
        data: {
          depth: record.depth,
          discoverySource: record.discoverySource,
          discoveredFromId: record.discoveredFromHash ? this.idFor(record.discoveredFromHash) : null,
          discoveredFromHash: record.discoveredFromHash,
        },
      });
    }
  }

  async claim(limit: number): Promise<CrawlUrlRecord[]> {
    if (limit <= 0) return [];
    const rows = await this.client.$queryRawUnsafe<Row>(CLAIM_CRAWL_URLS_SQL, this.crawlJobId, limit);
    return rows.map(toRecord);
  }

  async update(urlHash: string, patch: CrawlUrlPatch): Promise<void> {
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      // discoveredFromHash is a port-level concept; the column stores an id.
      if (key === 'discoveredFromHash') {
        data['discoveredFromId'] = value ? this.idFor(value as string) : null;
        data['discoveredFromHash'] = value ?? null;
        continue;
      }
      data[key] = value;
    }
    if (Object.keys(data).length === 0) return;
    await this.client.crawlUrl.update({ where: { id: this.idFor(urlHash) }, data });
  }

  async counts(): Promise<CrawlCounts> {
    const where = { crawlJobId: this.crawlJobId };
    const statuses: CrawlUrlStatus[] = ['PENDING', 'IN_PROGRESS', 'FETCHED', 'SKIPPED', 'BLOCKED_BY_ROBOTS', 'ERROR'];

    const [total, ...perStatus] = await Promise.all([
      this.client.crawlUrl.count({ where }),
      ...statuses.map((status) => this.client.crawlUrl.count({ where: { ...where, status } })),
    ]);

    const [pending, inProgress, fetched, skipped, blocked, error] = perStatus;
    return {
      total: total ?? 0,
      pending: pending ?? 0,
      inProgress: inProgress ?? 0,
      fetched: fetched ?? 0,
      skipped: skipped ?? 0,
      blocked: blocked ?? 0,
      error: error ?? 0,
    };
  }

  async all(): Promise<CrawlUrlRecord[]> {
    const rows = (await this.client.crawlUrl.findMany({
      where: { crawlJobId: this.crawlJobId },
      orderBy: { createdAt: 'asc' },
    })) as Row[];
    return rows.map(toRecord);
  }

  async get(urlHash: string): Promise<CrawlUrlRecord | null> {
    const row = (await this.client.crawlUrl.findUnique({ where: { id: this.idFor(urlHash) } })) as Row | null;
    return row === null ? null : toRecord(row);
  }

  async reclaimStale(): Promise<number> {
    const result = await this.client.crawlUrl.updateMany({
      where: { crawlJobId: this.crawlJobId, status: 'IN_PROGRESS' },
      data: { status: 'PENDING' },
    });
    return result.count;
  }
}
