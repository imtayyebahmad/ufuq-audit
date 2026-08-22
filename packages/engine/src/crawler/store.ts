import type { RedirectHop } from './fetcher.ts';

/**
 * Crawl frontier persistence port.
 *
 * The crawler owns no state of its own — everything lives behind this
 * interface. That is what makes a crawl resumable after a worker crash: the
 * orchestrator can be reconstructed from the store and pick up exactly where it
 * stopped. It also means the whole crawler is testable without a database.
 *
 * Mirrors the `CrawlUrl` model in schema.prisma one-to-one.
 */

export type CrawlUrlStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'FETCHED'
  | 'SKIPPED'
  | 'BLOCKED_BY_ROBOTS'
  | 'ERROR';

export type DiscoverySource = 'SEED' | 'SITEMAP' | 'INTERNAL_LINK' | 'REDIRECT' | 'CANONICAL' | 'MANUAL';

export interface CrawlUrlRecord {
  url: string;
  urlHash: string;
  depth: number;
  discoverySource: DiscoverySource;
  discoveredFromHash: string | null;
  status: CrawlUrlStatus;
  isAllowedByRobots: boolean;
  httpStatus: number | null;
  contentType: string | null;
  contentLength: number | null;
  responseTimeMs: number | null;
  redirectTarget: string | null;
  redirectChain: RedirectHop[] | null;
  errorMessage: string | null;
  attempts: number;
  fetchedAt: Date | null;
}

export type NewCrawlUrl = Pick<
  CrawlUrlRecord,
  'url' | 'urlHash' | 'depth' | 'discoverySource' | 'discoveredFromHash'
> &
  Partial<Pick<CrawlUrlRecord, 'status' | 'isAllowedByRobots'>>;

export type CrawlUrlPatch = Partial<Omit<CrawlUrlRecord, 'url' | 'urlHash'>>;

/**
 * Sentinel depth for URLs known only from the sitemap.
 *
 * `depth` means *click depth* — the shortest internal-link path from the seed.
 * A sitemap entry proves a URL exists, not that anything links to it, so it
 * enters with no click path. If a link to it is found later the real depth
 * replaces this. Anything still at SITEMAP_DEPTH when the crawl ends is an
 * orphan page, which is exactly what `links.orphan-page` reports.
 */
export const SITEMAP_DEPTH = -1;

export interface CrawlCounts {
  total: number;
  pending: number;
  inProgress: number;
  fetched: number;
  skipped: number;
  blocked: number;
  error: number;
}

export interface CrawlStore {
  /**
   * Insert new URLs. For URLs already present, keep the row but improve it if
   * this discovery represents a shorter click path. Returns how many were new.
   */
  enqueue(records: NewCrawlUrl[]): Promise<number>;
  /** Atomically move up to `limit` PENDING rows to IN_PROGRESS and return them. */
  claim(limit: number): Promise<CrawlUrlRecord[]>;
  /** Record the outcome of a fetch. */
  update(urlHash: string, patch: CrawlUrlPatch): Promise<void>;
  counts(): Promise<CrawlCounts>;
  all(): Promise<CrawlUrlRecord[]>;
  get(urlHash: string): Promise<CrawlUrlRecord | null>;
  /**
   * Return IN_PROGRESS rows to PENDING. Called on resume: anything left
   * IN_PROGRESS was owned by a worker that died mid-fetch.
   */
  reclaimStale(): Promise<number>;
}

/** In-memory store: unit tests, the free single-URL widget, and dry runs. */
export class InMemoryCrawlStore implements CrawlStore {
  private readonly rows = new Map<string, CrawlUrlRecord>();

  async enqueue(records: NewCrawlUrl[]): Promise<number> {
    let added = 0;
    for (const record of records) {
      const existing = this.rows.get(record.urlHash);
      if (existing) {
        // A shorter click path wins, and a real link always beats a sitemap
        // entry — otherwise depth would depend on discovery order.
        const isBetter =
          record.depth >= 0 && (existing.depth < 0 || record.depth < existing.depth);
        if (isBetter) {
          existing.depth = record.depth;
          existing.discoverySource = record.discoverySource;
          existing.discoveredFromHash = record.discoveredFromHash;
        }
        continue;
      }
      this.rows.set(record.urlHash, {
        url: record.url,
        urlHash: record.urlHash,
        depth: record.depth,
        discoverySource: record.discoverySource,
        discoveredFromHash: record.discoveredFromHash,
        status: record.status ?? 'PENDING',
        isAllowedByRobots: record.isAllowedByRobots ?? true,
        httpStatus: null,
        contentType: null,
        contentLength: null,
        responseTimeMs: null,
        redirectTarget: null,
        redirectChain: null,
        errorMessage: null,
        attempts: 0,
        fetchedAt: null,
      });
      added++;
    }
    return added;
  }

  async claim(limit: number): Promise<CrawlUrlRecord[]> {
    const claimed: CrawlUrlRecord[] = [];
    // Breadth-first: shallower URLs first, so maxPages truncation keeps the
    // pages closest to the homepage — the ones that actually matter. Orphans
    // (SITEMAP_DEPTH) sort last rather than first, which a raw numeric sort on
    // a negative sentinel would get exactly backwards.
    const sortKey = (d: number) => (d < 0 ? Number.MAX_SAFE_INTEGER : d);
    const pending = [...this.rows.values()]
      .filter((r) => r.status === 'PENDING')
      .sort((a, b) => sortKey(a.depth) - sortKey(b.depth));

    for (const row of pending) {
      if (claimed.length >= limit) break;
      row.status = 'IN_PROGRESS';
      claimed.push({ ...row });
    }
    return claimed;
  }

  async update(urlHash: string, patch: CrawlUrlPatch): Promise<void> {
    const row = this.rows.get(urlHash);
    if (!row) return;
    Object.assign(row, patch);
  }

  async counts(): Promise<CrawlCounts> {
    const counts: CrawlCounts = { total: 0, pending: 0, inProgress: 0, fetched: 0, skipped: 0, blocked: 0, error: 0 };
    for (const row of this.rows.values()) {
      counts.total++;
      if (row.status === 'PENDING') counts.pending++;
      else if (row.status === 'IN_PROGRESS') counts.inProgress++;
      else if (row.status === 'FETCHED') counts.fetched++;
      else if (row.status === 'SKIPPED') counts.skipped++;
      else if (row.status === 'BLOCKED_BY_ROBOTS') counts.blocked++;
      else if (row.status === 'ERROR') counts.error++;
    }
    return counts;
  }

  async all(): Promise<CrawlUrlRecord[]> {
    return [...this.rows.values()].map((r) => ({ ...r }));
  }

  async get(urlHash: string): Promise<CrawlUrlRecord | null> {
    const row = this.rows.get(urlHash);
    return row ? { ...row } : null;
  }

  async reclaimStale(): Promise<number> {
    let reclaimed = 0;
    for (const row of this.rows.values()) {
      if (row.status === 'IN_PROGRESS') {
        row.status = 'PENDING';
        reclaimed++;
      }
    }
    return reclaimed;
  }
}
