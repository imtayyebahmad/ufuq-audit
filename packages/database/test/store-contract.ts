import type { CrawlStore, NewCrawlUrl } from '../../engine/src/crawler/store.ts';
import { SITEMAP_DEPTH } from '../../engine/src/crawler/store.ts';

/**
 * `CrawlStore` contract.
 *
 * Run against every implementation. The crawler is written against this port
 * and nothing else, so any behaviour it relies on has to be pinned here rather
 * than in one implementation's own tests — otherwise the in-memory store and
 * the Postgres store can drift apart and only production notices.
 */

export interface ContractHarness {
  name: string;
  /** Fresh, empty store. */
  create(): Promise<CrawlStore>;
}

export type Assert = (name: string, cond: boolean, detail?: string) => void;

const hash = (n: number) => `${n}`.padStart(64, '0');

function url(n: number): NewCrawlUrl {
  return {
    url: `https://example.test/p${n}`,
    urlHash: hash(n),
    depth: 1,
    discoverySource: 'INTERNAL_LINK',
    discoveredFromHash: null,
  };
}

export async function runStoreContract(harness: ContractHarness, assert: Assert): Promise<void> {
  const t = (name: string) => `${harness.name}: ${name}`;

  // ---- enqueue + dedupe --------------------------------------------------
  {
    const store = await harness.create();
    assert(t('empty store has zero counts'), (await store.counts()).total === 0);
    assert(t('enqueue returns the number newly added'), (await store.enqueue([url(1), url(2)])) === 2);
    assert(t('re-enqueuing an existing URL adds nothing'), (await store.enqueue([url(1)])) === 0);
    assert(t('duplicates within one batch collapse'), (await store.enqueue([url(3), url(3)])) === 1);
    const counts = await store.counts();
    assert(t('total reflects unique URLs'), counts.total === 3, `${counts.total}`);
    assert(t('new rows are PENDING'), counts.pending === 3, `${counts.pending}`);
    assert(t('enqueue of nothing is a no-op'), (await store.enqueue([])) === 0);
  }

  // ---- depth improvement --------------------------------------------------
  {
    const store = await harness.create();
    await store.enqueue([{ ...url(1), depth: SITEMAP_DEPTH, discoverySource: 'SITEMAP' }]);
    assert(t('sitemap URL stored with no click path'), (await store.get(hash(1)))!.depth === SITEMAP_DEPTH);

    await store.enqueue([{ ...url(1), depth: 2, discoveredFromHash: hash(9) }]);
    const improved = (await store.get(hash(1)))!;
    assert(t('a real link replaces the orphan sentinel'), improved.depth === 2, `${improved.depth}`);
    assert(t('provenance is updated too'), improved.discoverySource === 'INTERNAL_LINK');
    assert(t('discoveredFromHash round-trips'), improved.discoveredFromHash === hash(9), `${improved.discoveredFromHash}`);

    await store.enqueue([{ ...url(1), depth: 1 }]);
    assert(t('a shorter path wins'), (await store.get(hash(1)))!.depth === 1);

    await store.enqueue([{ ...url(1), depth: 5 }]);
    assert(t('a longer path never overwrites a shorter one'), (await store.get(hash(1)))!.depth === 1);

    await store.enqueue([{ ...url(1), depth: SITEMAP_DEPTH, discoverySource: 'SITEMAP' }]);
    assert(t('a sitemap entry never erases a known click path'), (await store.get(hash(1)))!.depth === 1);
  }

  // ---- claim ---------------------------------------------------------------
  {
    const store = await harness.create();
    await store.enqueue([
      { ...url(1), depth: 3 },
      { ...url(2), depth: 1 },
      { ...url(3), depth: SITEMAP_DEPTH, discoverySource: 'SITEMAP' },
      { ...url(4), depth: 2 },
    ]);

    const first = await store.claim(2);
    assert(t('claim returns the requested number'), first.length === 2, `${first.length}`);
    assert(t('claim is breadth-first'), first[0]!.depth === 1 && first[1]!.depth === 2,
      first.map((r) => r.depth).join(','));

    const afterClaim = await store.counts();
    assert(t('claimed rows move to IN_PROGRESS'), afterClaim.inProgress === 2, `${afterClaim.inProgress}`);
    assert(t('claimed rows leave the pending pool'), afterClaim.pending === 2, `${afterClaim.pending}`);

    const second = await store.claim(10);
    assert(t('a second claim never returns the same rows'),
      second.every((r) => !first.some((f) => f.urlHash === r.urlHash)), `${second.length} returned`);
    assert(t('orphans are claimed last'), second[second.length - 1]!.depth === SITEMAP_DEPTH);
    assert(t('claim on an empty pool returns nothing'), (await store.claim(5)).length === 0);
    assert(t('claim(0) is a no-op'), (await store.claim(0)).length === 0);
  }

  // ---- update + counts -----------------------------------------------------
  {
    const store = await harness.create();
    await store.enqueue([url(1), url(2), url(3), url(4)]);
    await store.claim(4);

    await store.update(hash(1), {
      status: 'FETCHED', httpStatus: 200, contentType: 'text/html', contentLength: 4096,
      responseTimeMs: 120, attempts: 1, fetchedAt: new Date('2026-08-01T00:00:00Z'),
    });
    await store.update(hash(2), { status: 'ERROR', errorMessage: 'ECONNRESET', attempts: 3 });
    await store.update(hash(3), { status: 'BLOCKED_BY_ROBOTS', isAllowedByRobots: false });
    await store.update(hash(4), { status: 'SKIPPED' });

    const counts = await store.counts();
    assert(t('counts split by status'),
      counts.fetched === 1 && counts.error === 1 && counts.blocked === 1 && counts.skipped === 1,
      JSON.stringify(counts));
    assert(t('counts sum to total'),
      counts.pending + counts.inProgress + counts.fetched + counts.skipped + counts.blocked + counts.error === counts.total);

    const fetched = (await store.get(hash(1)))!;
    assert(t('scalar fields persist'), fetched.httpStatus === 200 && fetched.contentLength === 4096);
    assert(t('dates persist'), fetched.fetchedAt instanceof Date && fetched.fetchedAt.getUTCFullYear() === 2026);
    assert(t('error message persists'), (await store.get(hash(2)))!.errorMessage === 'ECONNRESET');
    assert(t('booleans persist'), (await store.get(hash(3)))!.isAllowedByRobots === false);
    assert(t('update with an empty patch is safe'), await (async () => {
      await store.update(hash(1), {});
      return (await store.get(hash(1)))!.httpStatus === 200;
    })());
  }

  // ---- JSON round-trip -----------------------------------------------------
  {
    const store = await harness.create();
    await store.enqueue([url(1)]);
    const chain = [
      { url: 'https://example.test/a', status: 301, location: 'https://example.test/b' },
      { url: 'https://example.test/b', status: 301, location: 'https://example.test/c' },
    ];
    await store.update(hash(1), { redirectChain: chain, redirectTarget: 'https://example.test/c' });
    const row = (await store.get(hash(1)))!;
    assert(t('redirect chain survives the round trip'), JSON.stringify(row.redirectChain) === JSON.stringify(chain));
    assert(t('redirect target persists'), row.redirectTarget === 'https://example.test/c');
  }

  // ---- reclaimStale --------------------------------------------------------
  {
    const store = await harness.create();
    await store.enqueue([url(1), url(2), url(3)]);
    await store.claim(3);
    await store.update(hash(1), { status: 'FETCHED', httpStatus: 200 });

    const reclaimed = await store.reclaimStale();
    assert(t('reclaims only the still-in-flight rows'), reclaimed === 2, `${reclaimed}`);

    const counts = await store.counts();
    assert(t('reclaimed rows return to PENDING'), counts.pending === 2, `${counts.pending}`);
    assert(t('completed work is not reclaimed'), counts.fetched === 1);
    assert(t('reclaim is idempotent'), (await store.reclaimStale()) === 0);
  }

  // ---- all() + get() -------------------------------------------------------
  {
    const store = await harness.create();
    await store.enqueue([url(1), url(2)]);
    const all = await store.all();
    assert(t('all() returns every row'), all.length === 2);
    assert(t('all() rows carry their URL'), all.every((r) => r.url.startsWith('https://example.test/')));
    assert(t('get() finds a known hash'), (await store.get(hash(1)))!.urlHash === hash(1));
    assert(t('get() returns null for an unknown hash'), (await store.get(hash(999))) === null);
  }

  // ---- isolation between stores --------------------------------------------
  {
    const a = await harness.create();
    const b = await harness.create();
    await a.enqueue([url(1)]);
    assert(t('stores do not share state'), (await b.counts()).total === 0);
  }
}
