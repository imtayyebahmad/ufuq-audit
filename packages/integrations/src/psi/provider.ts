import { fetchPagespeedInsights, type PsiClientOptions } from './client.ts';
import { mapPsiResponse, type MappedPerformanceSample } from './map.ts';
import type { PsiStrategy } from './types.ts';

/**
 * Implements the worker's `PerformanceProvider` port
 * (apps/worker/src/processors/enrich.processor.ts) against the real PSI API.
 *
 * Structurally typed rather than imported: @ufuq/integrations has no
 * compile-time dependency on @ufuq/worker, matching how @ufuq/database
 * implements the engine's persistence port without importing worker code.
 */
export interface PerformanceProviderPort {
  fetch(origin: string, urls: string[]): Promise<MappedPerformanceSample[]>;
}

export interface PageSpeedInsightsProviderOptions {
  apiKey: string | null | undefined;
  strategies?: readonly PsiStrategy[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  endpoint?: string;
}

export class PageSpeedInsightsProvider implements PerformanceProviderPort {
  private readonly clientOptions: PsiClientOptions;
  private readonly strategies: readonly PsiStrategy[];

  constructor(options: PageSpeedInsightsProviderOptions) {
    this.clientOptions = {
      apiKey: options.apiKey,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      endpoint: options.endpoint,
    };
    // Mobile only by default: it is the CWV field-data baseline Google itself
    // leads with, and it halves the PSI quota a crawl spends versus fetching
    // both strategies for every URL.
    this.strategies = options.strategies ?? ['mobile'];
  }

  async fetch(_origin: string, urls: string[]): Promise<MappedPerformanceSample[]> {
    const samples: MappedPerformanceSample[] = [];

    // Sequential, not Promise.all: PSI's per-key quota is a rate, not a burst
    // allowance, and the `enrich` queue's own limiter (60/min) assumes each
    // job makes a bounded, roughly-paced number of calls rather than a spike.
    for (const url of urls) {
      for (const strategy of this.strategies) {
        const response = await fetchPagespeedInsights(url, strategy, this.clientOptions);
        samples.push(mapPsiResponse(url, strategy, response));
      }
    }

    return samples;
  }
}
