import { DOCUMENT, inject, Service, signal } from '@angular/core';
import type { Position } from '@roadtrip/core';
import { RUNTIME_CONFIG } from '../../config/runtime-config';
import { findBasemap, type Basemap } from './basemap';
import { corridorTiles } from './corridor-tiles';

/** `public/sw.js` answers from caches so named when a tile cannot be fetched. */
export const TILE_CACHE_PREFIX = 'roadtrip-offline-map:';
export const SAVED_MAP_KEY = 'roadtrip:offline-map';
/** `public/sw.js` never answers a request with this header from a saved map. */
export const DOWNLOAD_HEADER = 'X-Roadtrip-Offline-Download';
/** Held while a map is downloaded, across tabs. */
const LOCK = 'roadtrip:offline-map';
/** A download with more of its tiles missing than this has failed. */
const MAX_MISSING = 0.01;
export const CORRIDOR_METERS = 2000;
/** Bounds on what one saved map may take. */
export const MAX_TILES = 6000;
export const MAX_BYTES = 250 * 1024 * 1024;
const CONCURRENCY = 6;
const TIMEOUT_MS = 20_000;
/** This many failures in a row is taken for a lost network. */
const GIVE_UP_AFTER = 20;

/** What is saved on this device, kept in `localStorage`. */
export interface SavedMap {
  /** The name of the cache that holds it. */
  readonly cache: string;
  readonly tripId: string;
  readonly tripName: string;
  readonly routeKey: string;
  readonly savedAt: string;
  readonly bytes: number;
  /** Every level up to this is saved; null if not even the first one is. */
  readonly maxZoom: number | null;
  /** Parts that could not be fetched. */
  readonly missing: number;
}

export interface SaveRequest {
  readonly tripId: string;
  readonly tripName: string;
  readonly routeKey: string;
  readonly geometry: readonly Position[];
}

/** The one map saved for offline use: the corridor along one trip's route. */
@Service()
export class OfflineMap {
  private readonly window = inject(DOCUMENT).defaultView!;
  private readonly styleUrl = inject(RUNTIME_CONFIG).mapStyleUrl;
  private running: { readonly tripId: string; readonly abort: AbortController } | null = null;

  private readonly current = signal(this.read());
  readonly saved = this.current.asReadonly();
  private readonly fraction = signal<number | null>(null);
  /** From 0 to 1 while a map is being saved, else null. */
  readonly progress = this.fraction.asReadonly();
  private readonly failure = signal('');
  readonly error = this.failure.asReadonly();

  constructor() {
    void this.tidy().catch(() => undefined);
  }

  /** Null when this deployment's map may not be saved. Rejects when that cannot be told. */
  basemap(): Promise<Basemap | null> {
    return findBasemap(this.styleUrl, this.window.document.baseURI, (input, init) =>
      this.window.fetch(input, init),
    );
  }

  /**
   * Saves a map in place of the one there is, which is kept until the new one is whole. Failures
   * are reported in `error`.
   */
  async save(request: SaveRequest): Promise<void> {
    if (this.running) return;
    const abort = new AbortController();
    this.running = { tripId: request.tripId, abort };
    this.failure.set('');
    this.fraction.set(0);
    try {
      await this.locked(async (free) => {
        if (!free) throw new OfflineError('Another tab is saving a map.');
        await this.download(request, abort.signal);
      });
    } catch (error) {
      if (!abort.signal.aborted) this.failure.set(describe(error));
    } finally {
      this.running = null;
      this.fraction.set(null);
    }
  }

  /** Stops saving. The map saved before stays. */
  cancel(): void {
    this.running?.abort.abort();
  }

  async remove(): Promise<void> {
    this.cancel();
    this.failure.set('');
    this.store(null);
    await this.drop();
  }

  /** For a deleted trip: its map, name and places are not kept. */
  async forget(tripId: string): Promise<void> {
    if (this.running?.tripId === tripId) this.cancel();
    // Another tab may have saved since this one looked.
    if (this.read()?.tripId === tripId) await this.remove().catch(() => undefined);
  }

  private async download(
    { tripId, tripName, routeKey, geometry }: SaveRequest,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.window.navigator.serviceWorker?.controller) {
      throw new OfflineError('The app is not ready to work offline yet. Reload, then try again.');
    }
    const basemap = await this.basemap();
    if (!basemap) throw new OfflineError("This site's map cannot be saved.");
    const descriptions = await Promise.all(
      basemap.descriptions.map(async (url) => [url, await this.fetch(url, signal)] as const),
    );
    const { urls, maxZoom, levels } = plan(basemap, geometry);
    signal.throwIfAborted();

    // Left by a download that a closed tab cut short.
    await this.drop(this.read()?.cache);
    const name = `${this.prefix()}${Date.now()}`;
    let done = false;
    try {
      const cache = await this.window.caches.open(name);
      // Asks the browser not to evict it when space runs short.
      void this.window.navigator.storage?.persist?.();
      for (const [url, { response }] of descriptions) await cache.put(url, response);

      let next = 0;
      let bytes = 0;
      let missing = 0;
      let inARow = 0;
      let failed: unknown;
      const worker = async () => {
        while (next < urls.length && bytes < MAX_BYTES && !failed && !signal.aborted) {
          const url = urls[next++];
          try {
            const { response, size } = await this.fetch(url, signal).catch(() =>
              this.fetch(url, signal),
            );
            signal.throwIfAborted();
            await cache.put(url, response);
            bytes += size;
            inARow = 0;
          } catch (error) {
            if (isQuota(error)) failed = error;
            else if (++inARow >= GIVE_UP_AFTER) failed = new OfflineError('The download stopped.');
            missing++;
          }
          this.fraction.set(next / urls.length);
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));

      signal.throwIfAborted();
      if (failed) throw failed;
      if (missing > next * MAX_MISSING) throw new OfflineError('Too much could not be downloaded.');
      // Removed in another tab while it was being saved.
      if (!(await this.window.caches.has(name))) return;
      // The levels are fetched in order, so those before the first tile not fetched are whole.
      const whole = levels.filter(({ end }) => end <= next).at(-1)?.zoom ?? null;
      this.store({
        cache: name,
        tripId,
        tripName,
        routeKey,
        savedAt: new Date().toISOString(),
        bytes,
        missing,
        maxZoom: next < urls.length ? whole : maxZoom,
      });
      done = true;
      await this.drop(name);
    } finally {
      if (!done) await this.window.caches.delete(name);
    }
  }

  /** Drops what a cut-short download left, and forgets a map the browser has evicted. */
  private async tidy(): Promise<void> {
    if (!this.window.caches) return;
    await this.locked(async (free) => {
      if (!free) return;
      const saved = this.read();
      if (saved && !(await this.window.caches.has(saved.cache))) this.store(null);
      await this.drop(saved?.cache);
    });
  }

  /** Deletes this app's map caches, all or all but one. */
  private async drop(keep?: string): Promise<void> {
    const names = (await this.window.caches?.keys()) ?? [];
    for (const name of names) {
      if (name.startsWith(this.prefix()) && name !== keep) await this.window.caches.delete(name);
    }
  }

  /** Runs `task`, telling it whether no other tab is downloading. */
  private async locked(task: (free: boolean) => Promise<void>): Promise<void> {
    const locks = this.window.navigator.locks;
    if (!locks) return task(true);
    await locks.request(LOCK, { ifAvailable: true }, (lock) => task(!!lock));
  }

  /** A response to keep, with its size. Rejects for anything that is not the file asked for. */
  private async fetch(url: string, signal: AbortSignal) {
    const response = await this.window.fetch(url, {
      // Never the browser's HTTP cache, which may hold an older basemap.
      cache: 'no-cache',
      // Or a saved copy could pass for a download when there is no network.
      headers: { [DOWNLOAD_HEADER]: '1' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
    // A redirect is an authenticating proxy's sign-in page.
    if (!response.ok || response.redirected) throw new Error(`HTTP ${response.status}`);
    const body = await response.arrayBuffer();
    return {
      response: new Response(response.status === 204 ? null : body, response),
      size: body.byteLength,
    };
  }

  private prefix(): string {
    // A path cannot hold `#`, so no other deployment on this origin shares the prefix.
    return `${TILE_CACHE_PREFIX}${new URL('./', this.window.document.baseURI).pathname}#`;
  }

  private read(): SavedMap | null {
    try {
      return JSON.parse(this.window.localStorage.getItem(SAVED_MAP_KEY) ?? 'null');
    } catch {
      return null;
    }
  }

  private store(saved: SavedMap | null): void {
    this.current.set(saved);
    try {
      if (saved) this.window.localStorage.setItem(SAVED_MAP_KEY, JSON.stringify(saved));
      else this.window.localStorage.removeItem(SAVED_MAP_KEY);
    } catch {
      // Without storage the panel forgets it on reload; the tiles still work.
    }
  }
}

/** Every address to fetch, coarsest level first, and where each level ends in the list. */
function plan({ sources }: Basemap, geometry: readonly Position[]) {
  const areas = sources.map((source) => ({
    source,
    ...corridorTiles(geometry, {
      minZoom: source.minZoom,
      maxZoom: source.maxZoom,
      bufferMeters: CORRIDOR_METERS,
      maxTiles: Math.floor(MAX_TILES / sources.length),
    }),
  }));
  const tiles = areas
    .flatMap(({ source, tiles }) => tiles.map((tile) => ({ source, tile })))
    .sort((a, b) => a.tile.z - b.tile.z);
  const urls = tiles.map(({ source, tile: { z, x, y } }) =>
    source.template.replace('{z}', `${z}`).replace('{x}', `${x}`).replace('{y}', `${y}`),
  );
  const levels: { zoom: number; end: number }[] = [];
  tiles.forEach(({ tile: { z } }, index) => {
    if (levels.at(-1)?.zoom === z) levels.at(-1)!.end = index + 1;
    else levels.push({ zoom: z, end: index + 1 });
  });
  const reached = areas.map((area) => area.maxZoom);
  const maxZoom = reached.includes(null) ? null : Math.min(...(reached as number[]));
  return { urls, levels, maxZoom };
}

class OfflineError extends Error {}

const isQuota = (error: unknown) => (error as Error | null)?.name === 'QuotaExceededError';

function describe(error: unknown): string {
  if (isQuota(error)) {
    return 'There is not enough space on this device for the map. Removing a saved map makes room.';
  }
  if (error instanceof OfflineError) return error.message;
  return 'The map could not be downloaded. Check your connection and try again.';
}
