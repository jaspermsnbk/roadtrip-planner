import { DOCUMENT, inject, Service, signal } from '@angular/core';
import type { Position } from '@roadtrip/core';
import { RUNTIME_CONFIG } from '../../config/runtime-config';
import { findBasemap, type Basemap } from './basemap';
import { corridorTiles } from './corridor-tiles';

/** `public/sw.js` answers from the cache of this name when a tile cannot be fetched. */
export const TILE_CACHE_PREFIX = 'roadtrip-offline-map:';
export const SAVED_MAP_KEY = 'roadtrip:offline-map';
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
  readonly tripId: string;
  readonly tripName: string;
  readonly routeKey: string;
  readonly savedAt: string;
  readonly bytes: number;
  /** Every level up to this is saved; null while saving, or if not even the first one is. */
  readonly maxZoom: number | null;
  /** Parts that could not be fetched. */
  readonly missing: number;
  readonly complete: boolean;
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
  private abort: AbortController | null = null;

  private readonly current = signal(this.read());
  readonly saved = this.current.asReadonly();
  private readonly fraction = signal<number | null>(null);
  /** From 0 to 1 while a map is being saved, else null. */
  readonly progress = this.fraction.asReadonly();
  private readonly failure = signal('');
  readonly error = this.failure.asReadonly();

  /** Null when this deployment's map may not be saved. Rejects when that cannot be told. */
  basemap(): Promise<Basemap | null> {
    return findBasemap(this.styleUrl, this.window.document.baseURI, (input, init) =>
      this.window.fetch(input, init),
    );
  }

  /** Replaces the saved map. Failures are reported in `error`. */
  async save(request: SaveRequest): Promise<void> {
    if (this.abort) return;
    const abort = (this.abort = new AbortController());
    this.failure.set('');
    this.fraction.set(0);
    try {
      await this.download(request, abort.signal);
    } catch (error) {
      if (!abort.signal.aborted) this.failure.set(describe(error));
    } finally {
      this.abort = null;
      this.fraction.set(null);
    }
  }

  /** Stops saving and drops what was saved so far. */
  cancel(): Promise<void> {
    return this.remove();
  }

  async remove(): Promise<void> {
    this.abort?.abort();
    this.failure.set('');
    this.store(null);
    await this.window.caches?.delete(this.cacheName());
  }

  private async download(
    { tripId, tripName, routeKey, geometry }: SaveRequest,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.window.navigator.serviceWorker?.controller) {
      throw new OfflineError('The app is not ready to work offline yet. Reload, then try again.');
    }
    // Read before anything is dropped: without a network, the old map stays.
    const basemap = await this.basemap();
    if (!basemap) throw new OfflineError("This site's map cannot be saved.");
    const descriptions = await Promise.all(
      basemap.descriptions.map(async (url) => [url, await this.fetch(url, signal)] as const),
    );

    const { urls, maxZoom, levels } = plan(basemap, geometry);
    signal.throwIfAborted();
    await this.window.caches.delete(this.cacheName());
    const cache = await this.window.caches.open(this.cacheName());
    // Or a map cancelled just now would be listed again.
    signal.throwIfAborted();
    // Asks the browser not to evict it when space runs short.
    void this.window.navigator.storage?.persist?.();
    let saved: SavedMap = {
      tripId,
      tripName,
      routeKey,
      savedAt: new Date().toISOString(),
      bytes: 0,
      maxZoom: null,
      missing: 0,
      complete: false,
    };
    // Written at once, so that a map left half saved by a closed tab can be removed.
    this.store(saved);
    for (const [url, { response }] of descriptions) await cache.put(url, response);

    let next = 0;
    let bytes = 0;
    let missing = 0;
    let inARow = 0;
    let failed: unknown;
    const worker = async () => {
      while (next < urls.length && bytes < MAX_BYTES && !failed) {
        const index = next++;
        const url = urls[index];
        try {
          const { response, size } = await this.fetch(url, signal);
          signal.throwIfAborted();
          await cache.put(url, response);
          bytes += size;
          inARow = 0;
        } catch (error) {
          if (signal.aborted || isQuota(error)) failed = error;
          else if (++inARow >= GIVE_UP_AFTER) failed = new OfflineError('The download stopped.');
          missing++;
        }
        this.fraction.set(next / urls.length);
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    // Cancelled: `remove` may have run before the last tile was written.
    if (signal.aborted) {
      await this.window.caches.delete(this.cacheName());
      return;
    }
    // The levels are fetched in order, so those before the first tile not fetched are whole.
    const whole = levels.filter(({ end }) => end <= next).at(-1)?.zoom ?? null;
    saved = {
      ...saved,
      bytes,
      missing,
      maxZoom: failed || next < urls.length ? whole : maxZoom,
      complete: !failed,
    };
    this.store(saved);
    if (failed) throw failed;
  }

  /** A response to keep, with its size. Rejects for anything that is not the file asked for. */
  private async fetch(url: string, signal: AbortSignal) {
    const response = await this.window.fetch(url, {
      // Never the browser's HTTP cache, which may hold an older basemap.
      cache: 'no-cache',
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

  private cacheName(): string {
    return TILE_CACHE_PREFIX + new URL('./', this.window.document.baseURI).pathname;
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
  if (isQuota(error)) return 'There is not enough space on this device for the map.';
  if (error instanceof OfflineError) return error.message;
  return 'The map could not be downloaded. Check your connection and try again.';
}
