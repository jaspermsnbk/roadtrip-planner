import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RUNTIME_CONFIG, DEFAULT_RUNTIME_CONFIG } from '../../config/runtime-config';
import { MAX_BYTES, MAX_TILES, OfflineMap, SAVED_MAP_KEY } from './offline-map';

const BASE = 'https://trips.example/';
const STYLE = `${BASE}map-style.json`;
const TEMPLATE = `${BASE}tiles/basemap/{z}/{x}/{y}.mvt`;
const REQUEST = {
  tripId: 'trip',
  tripName: 'West',
  routeKey: 'key',
  geometry: [
    [-104.99, 39.739],
    [-105.1, 39.75],
  ] as const,
};

function setUp({ template = TEMPLATE, size = 10 } = {}) {
  const cache = new Map<string, Response>();
  const caches = {
    open: async () => ({ put: async (url: string, value: Response) => void cache.set(url, value) }),
    delete: vi.fn(async () => (cache.clear(), true)),
  };
  const stored = new Map<string, string>();
  let online = true;
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    if (!online) throw new TypeError('offline');
    const url = String(input);
    return url === STYLE
      ? Response.json({ sources: { map: { type: 'vector', tiles: [template] } } })
      : new Response(new Uint8Array(size));
  });
  const window = {
    caches,
    fetch,
    document: { baseURI: BASE },
    navigator: { serviceWorker: { controller: {} } },
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: DOCUMENT, useValue: { defaultView: window, querySelectorAll: () => [] } },
      { provide: RUNTIME_CONFIG, useValue: { ...DEFAULT_RUNTIME_CONFIG, mapStyleUrl: STYLE } },
    ],
  });
  const map = TestBed.inject(OfflineMap);
  return { map, cache, fetch, window, stored, goOffline: () => (online = false) };
}

const tileRequests = (fetch: { mock: { calls: unknown[][] } }) =>
  fetch.mock.calls.map(([url]) => String(url)).filter((url) => url !== STYLE);

describe('OfflineMap', () => {
  it('saves the tiles along the route, within its bound, and removes them', async () => {
    const { map, cache, stored } = setUp();
    await map.save(REQUEST);
    expect(map.error()).toBe('');
    expect(cache.size).toBeGreaterThan(10);
    expect(cache.size).toBeLessThanOrEqual(MAX_TILES);
    expect([...cache.keys()].every((url) => url.startsWith(`${BASE}tiles/`))).toBe(true);
    expect(map.saved()).toMatchObject({
      tripId: 'trip',
      bytes: cache.size * 10,
      maxZoom: 14,
      missing: 0,
      complete: true,
    });
    expect(JSON.parse(stored.get(SAVED_MAP_KEY)!)).toEqual(map.saved());

    await map.remove();
    expect(cache.size).toBe(0);
    expect(map.saved()).toBeNull();
    expect(stored.size).toBe(0);
  });

  it('fetches nothing from a basemap that may not be kept', async () => {
    const { map, cache, fetch } = setUp({
      template: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    });
    await map.save(REQUEST);
    expect(map.error()).toContain('cannot be saved');
    expect(tileRequests(fetch)).toEqual([]);
    expect(cache.size).toBe(0);
  });

  it('keeps the saved map when there is no network to replace it', async () => {
    const { map, cache, goOffline } = setUp();
    await map.save(REQUEST);
    const size = cache.size;
    goOffline();
    await map.save(REQUEST);
    expect(map.error()).toContain('could not be downloaded');
    expect(cache.size).toBe(size);
    expect(map.saved()!.complete).toBe(true);
  });

  it('stops at the size bound and records the detail that was reached', async () => {
    const { map, cache } = setUp({ size: MAX_BYTES / 10 });
    await map.save(REQUEST);
    expect(cache.size).toBeLessThan(30);
    expect(map.saved()!.complete).toBe(true);
    expect(map.saved()!.maxZoom).toBeLessThan(14);
  }, 30_000);

  it('leaves nothing behind when cancelled', async () => {
    const { map, cache, fetch } = setUp();
    const saving = map.save(REQUEST);
    await vi.waitFor(() => expect(tileRequests(fetch).length).toBeGreaterThan(3));
    await map.cancel();
    await saving;
    expect(map.saved()).toBeNull();
    expect(map.progress()).toBeNull();
    expect(map.error()).toBe('');
    expect(cache.size).toBe(0);
  });

  it('asks for a reload while the app cannot yet work offline', async () => {
    const { map, window } = setUp();
    window.navigator.serviceWorker.controller = null as unknown as object;
    await map.save(REQUEST);
    expect(map.error()).toContain('Reload');
  });
});
