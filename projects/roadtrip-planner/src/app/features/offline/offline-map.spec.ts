import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RUNTIME_CONFIG, DEFAULT_RUNTIME_CONFIG } from '../../config/runtime-config';
import { DOWNLOAD_HEADER, MAX_BYTES, MAX_TILES, OfflineMap, SAVED_MAP_KEY } from './offline-map';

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
  const stores = new Map<string, Map<string, Response>>();
  const caches = {
    open: async (name: string) => {
      const entries = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, entries);
      return { put: async (url: string, value: Response) => void entries.set(url, value) };
    },
    delete: async (name: string) => stores.delete(name),
    has: async (name: string) => stores.has(name),
    keys: async () => [...stores.keys()],
  };
  const stored = new Map<string, string>();
  const network = { up: true, broken: (_url: string) => false };
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const url = String(input);
    // The style is there without a network, as the service worker keeps it.
    if (url === STYLE) {
      return Response.json({ sources: { map: { type: 'vector', tiles: [template] } } });
    }
    if (!network.up || network.broken(url)) throw new TypeError('offline');
    return new Response(new Uint8Array(size));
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
  /** Every tile address held, by cache. */
  const held = () => [...stores].map(([name, entries]) => [name, [...entries.keys()]] as const);
  return { map, stores, held, fetch, window, stored, network };
}

const tileRequests = (fetch: { mock: { calls: unknown[][] } }) =>
  fetch.mock.calls.map(([url]) => String(url)).filter((url) => url !== STYLE);

const OTHER = {
  ...REQUEST,
  tripId: 'other',
  geometry: [
    [-109.55, 38.573],
    [-109.6, 38.6],
  ] as const,
};

describe('OfflineMap', () => {
  it('saves the tiles along the route, within its bound, and removes them', async () => {
    const { map, held, stores, stored, fetch } = setUp();
    await map.save(REQUEST);
    expect(map.error()).toBe('');
    const [[name, urls]] = held();
    expect(urls.length).toBeGreaterThan(10);
    expect(urls.length).toBeLessThanOrEqual(MAX_TILES);
    expect(urls.every((url) => url.startsWith(`${BASE}tiles/`))).toBe(true);
    // Marked, so that the service worker does not answer with a saved copy.
    expect(fetch.mock.calls.at(-1)![1]!.headers).toEqual({ [DOWNLOAD_HEADER]: '1' });
    expect(map.saved()).toMatchObject({
      cache: name,
      tripId: 'trip',
      bytes: urls.length * 10,
      maxZoom: 14,
      missing: 0,
    });
    expect(JSON.parse(stored.get(SAVED_MAP_KEY)!)).toEqual(map.saved());

    await map.remove();
    expect(stores.size).toBe(0);
    expect(map.saved()).toBeNull();
    expect(stored.size).toBe(0);
  });

  it('replaces the map only once the new one is whole', async () => {
    const { map, held } = setUp();
    await map.save(REQUEST);
    const first = held();
    await map.save(OTHER);
    expect(map.saved()!.tripId).toBe('other');
    expect(held()).toHaveLength(1);
    expect(held()[0][1]).not.toEqual(first[0][1]);
  });

  it('fetches nothing from a basemap that may not be kept', async () => {
    const { map, stores, fetch } = setUp({
      template: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    });
    await map.save(REQUEST);
    expect(map.error()).toContain('cannot be saved');
    expect(tileRequests(fetch)).toEqual([]);
    expect(stores.size).toBe(0);
  });

  it('keeps the saved map when an update fails', async () => {
    const { map, held, network } = setUp();
    await map.save(REQUEST);
    const before = held();
    const saved = map.saved();

    // No network at all, then one that loses a part of the tiles.
    for (const failure of [
      () => (network.up = false),
      () => ((network.up = true), (network.broken = (url) => url.includes('/14/'))),
    ]) {
      failure();
      for (const request of [REQUEST, OTHER]) {
        await map.save(request);
        expect(map.error()).not.toBe('');
        expect(held()).toEqual(before);
        expect(map.saved()).toEqual(saved);
      }
    }
  });

  it('tries a tile again before counting it missing', async () => {
    const { map, network } = setUp();
    const tried = new Set<string>();
    network.broken = (url) => !tried.has(url) && !!tried.add(url);
    await map.save(REQUEST);
    expect(map.saved()!.missing).toBe(0);
  });

  it('stops at the size bound and records the detail that was reached', async () => {
    const { map, held } = setUp({ size: MAX_BYTES / 10 });
    await map.save(REQUEST);
    expect(held()[0][1].length).toBeLessThan(30);
    expect(map.saved()!.maxZoom).toBeLessThan(14);
  }, 30_000);

  it('drops only the new download when cancelled', async () => {
    const { map, held, fetch } = setUp();
    await map.save(REQUEST);
    const before = held();
    const saved = map.saved();
    fetch.mockClear();
    // Three tiles arrive, then the network hangs.
    const working = fetch.getMockImplementation()!;
    fetch.mockImplementation((input, init) =>
      tileRequests(fetch).length <= 3 || String(input) === STYLE
        ? working(input, init)
        : new Promise((_, reject) => {
            const stop = () => reject(init!.signal!.reason);
            // As `fetch` does, also for a signal that has aborted already.
            if (init!.signal!.aborted) stop();
            else init!.signal!.addEventListener('abort', stop);
          }),
    );

    const saving = map.save(OTHER);
    await vi.waitFor(() => expect(tileRequests(fetch).length).toBeGreaterThan(3));
    expect(held()).toHaveLength(2);
    map.cancel();
    await saving;
    expect(map.saved()).toEqual(saved);
    expect(held()).toEqual(before);
    expect(map.progress()).toBeNull();
    expect(map.error()).toBe('');
  });

  it('forgets the map of a deleted trip, and only of that one', async () => {
    const { map, stores, stored } = setUp();
    await map.save(REQUEST);
    await map.forget('other');
    expect(map.saved()).not.toBeNull();
    await map.forget('trip');
    expect(map.saved()).toBeNull();
    expect(stores.size).toBe(0);
    expect(stored.size).toBe(0);
  });

  it('asks for a reload while the app cannot yet work offline', async () => {
    const { map, window } = setUp();
    window.navigator.serviceWorker.controller = null as unknown as object;
    await map.save(REQUEST);
    expect(map.error()).toContain('Reload');
  });
});
