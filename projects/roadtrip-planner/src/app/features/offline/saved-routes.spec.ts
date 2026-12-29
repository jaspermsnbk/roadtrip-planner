import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { RouteResult } from '@roadtrip/core';
import { MAX_SAVED_ROUTES, SavedRoutes } from './saved-routes';

const route = (meters: number) => ({ distanceMeters: meters }) as RouteResult;

function setUp() {
  const entries = new Map<string, Response>();
  const cache = {
    delete: async (url: string) => entries.delete(url),
    put: async (url: string, response: Response) => void entries.set(url, response),
    keys: async () => [...entries.keys()],
    match: async (url: string) => entries.get(url)?.clone(),
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: DOCUMENT,
        useValue: {
          defaultView: {
            caches: { open: async () => cache },
            document: { baseURI: 'https://trips.example/' },
          },
          querySelectorAll: () => [],
        },
      },
    ],
  });
  return { saved: TestBed.inject(SavedRoutes), entries };
}

describe('SavedRoutes', () => {
  it('gives a route back only for the same trip and places', async () => {
    const { saved } = setUp();
    await saved.save('a', 'key', route(1));
    expect(await saved.load('a', 'key')).toEqual(route(1));
    expect(await saved.load('a', 'other')).toBeNull();
    expect(await saved.load('b', 'key')).toBeNull();
  });

  it('forgets a trip', async () => {
    const { saved, entries } = setUp();
    await saved.save('a', 'key', route(1));
    await saved.forget('a');
    expect(entries.size).toBe(0);
  });

  it('keeps a bounded number of trips, forgetting the least recently routed', async () => {
    const { saved, entries } = setUp();
    for (let i = 0; i <= MAX_SAVED_ROUTES; i++) {
      await saved.save(`${i}`, 'key', route(i));
      await saved.save('0', 'key', route(0));
    }
    expect(entries.size).toBe(MAX_SAVED_ROUTES);
    expect(await saved.load('0', 'key')).not.toBeNull();
    expect(await saved.load('1', 'key')).toBeNull();
  });
});
