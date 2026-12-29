import { DOCUMENT, inject, Service } from '@angular/core';
import type { RouteResult } from '@roadtrip/core';

export const ROUTE_CACHE = 'roadtrip-offline-routes';
/** The least recently routed trip is forgotten first. */
export const MAX_SAVED_ROUTES = 10;

/**
 * Keeps the last route of each trip, so that its days and drive times are still shown without a
 * network. A cache of what the router said, never part of the trip. Failing to keep or read one is
 * not an error.
 */
@Service()
export class SavedRoutes {
  private readonly window = inject(DOCUMENT).defaultView!;

  async save(tripId: string, key: string, route: RouteResult): Promise<void> {
    try {
      const cache = await this.window.caches.open(ROUTE_CACHE);
      const url = this.url(tripId);
      // Deleted first, so that `keys` lists the trips in the order they were last saved.
      await cache.delete(url);
      await cache.put(url, new Response(JSON.stringify({ key, route })));
      const kept = await cache.keys();
      for (const request of kept.slice(0, Math.max(0, kept.length - MAX_SAVED_ROUTES))) {
        await cache.delete(request);
      }
    } catch {
      // No Cache API, or storage is full.
    }
  }

  /** The trip's saved route, if it was for these same places. */
  async load(tripId: string, key: string): Promise<RouteResult | null> {
    try {
      const cache = await this.window.caches.open(ROUTE_CACHE);
      const saved = (await (await cache.match(this.url(tripId)))?.json()) as
        { key: string; route: RouteResult } | undefined;
      return saved?.key === key ? saved.route : null;
    } catch {
      return null;
    }
  }

  /** For a deleted trip. */
  async forget(tripId: string): Promise<void> {
    try {
      const cache = await this.window.caches.open(ROUTE_CACHE);
      await cache.delete(this.url(tripId));
    } catch {
      // Nothing was kept.
    }
  }

  private url(tripId: string): string {
    return new URL(`saved-route/${encodeURIComponent(tripId)}`, this.window.document.baseURI).href;
  }
}
