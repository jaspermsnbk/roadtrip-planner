import { TestBed } from '@angular/core/testing';
import { TripDataError } from '@roadtrip/core';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { TripStore } from './trip-store';

const location = { lng: -109.55, lat: 38.57 };

async function load(): Promise<TripStore> {
  const store = TestBed.inject(TripStore);
  await store.ready;
  return store;
}

/** A new app instance over the same browser storage. */
async function reload(): Promise<TripStore> {
  TestBed.resetTestingModule();
  return load();
}

const stopNames = (store: TripStore) => store.trip()!.stops.map((stop) => stop.name);

describe('TripStore', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    localStorage.clear();
  });

  it('starts with one untitled trip', async () => {
    const store = await load();
    expect(store.error()).toBeNull();
    expect(store.trips().map((t) => t.name)).toEqual(['Untitled trip']);
    expect(store.trip()?.stops).toEqual([]);
  });

  it('saves every kind of edit and restores it after a reload', async () => {
    let store = await load();
    const a = store.addStop({ name: 'A', location });
    const b = store.addStop({ name: 'B', location });
    store.addStop({ name: 'C', location }, 0);
    store.moveStop(a, 2);
    store.updateStop(b, { note: 'fuel', visitMinutes: 30, overnight: true });
    const link = store.addLink(b, { url: 'https://example.com', title: 'x' });
    store.updateLink(b, link, { title: undefined });
    const cost = store.addCost(b, { category: 'food', amount: 4 });
    store.updateCost(b, cost, { amount: 6 });
    store.updateSettings({ travelers: 3 });
    store.rename('  Utah  ');
    const saved = store.trip();

    expect(stopNames(store)).toEqual(['C', 'B', 'A']);
    expect(store.trips()[0]).toMatchObject({ name: 'Utah', stopCount: 3 });
    expect(saved!.stops[1].links).toEqual([{ id: link, url: 'https://example.com' }]);

    store = await reload();
    expect(store.trip()).toEqual(saved);

    store.removeCost(b, cost);
    store.removeLink(b, link);
    store.removeStop(a);
    store = await reload();
    expect(stopNames(store)).toEqual(['C', 'B']);
    expect(store.trip()!.stops[1]).toMatchObject({ links: [], costs: [] });
  });

  it('refuses invalid edits and changes nothing', async () => {
    const store = await load();
    const id = store.addStop({ name: 'A', location });
    const before = store.trip();
    for (const edit of [
      () => store.addStop({ name: 'B', location: { lng: 200, lat: 0 } }),
      () => store.updateStop(id, { visitMinutes: -1 }),
      () => store.addLink(id, { url: 'javascript:alert(1)' }),
      () => store.addCost(id, { category: 'food', amount: NaN }),
      () => store.updateSettings({ travelers: 0 }),
      () => store.rename(' '),
    ]) {
      expect(edit).toThrow(TripDataError);
    }
    expect(store.trip()).toBe(before);
  });

  it('creates, lists, switches, renames and deletes trips', async () => {
    let store = await load();
    const first = store.trip()!.id;
    const second = await store.createTrip('Second');
    expect(store.trip()!.id).toBe(second);

    await store.renameTrip(first, 'First');
    expect(
      store
        .trips()
        .map((t) => t.name)
        .sort(),
    ).toEqual(['First', 'Second']);
    expect(await store.openTrip(first)).toBe(true);
    expect(await store.openTrip('nope')).toBe(false);
    expect(store.trip()!.name).toBe('First');

    store = await reload();
    expect(store.trip()!.id).toBe(first);
    await store.deleteTrip(first);
    expect(store.trip()!.id).toBe(second);
    await store.deleteTrip(second);
    expect(store.trips().map((t) => t.name)).toEqual(['Untitled trip']);

    store = await reload();
    expect(store.trips()).toHaveLength(1);
  });

  it('imports an exported trip as a new one', async () => {
    let store = await load();
    store.addStop({ name: 'A', location });
    const original = store.trip()!;
    const content = await store.exportTrip(original.id);

    const imported = await store.importTrip(content);
    expect(imported).not.toBe(original.id);
    expect(store.trips()).toHaveLength(2);
    store = await reload();
    expect(store.trip()).toEqual({ ...original, id: imported });
  });

  it('changes nothing when an imported file is invalid', async () => {
    const store = await load();
    const [trips, trip] = [store.trips(), store.trip()];
    await expect(store.importTrip('{"format":"other"}')).rejects.toThrow(TripDataError);
    expect(store.trips()).toBe(trips);
    expect(store.trip()).toBe(trip);
  });

  it('keeps two tabs in step', async () => {
    const one = await load();
    const other = TestBed.runInInjectionContext(() => new TripStore());
    await other.ready;

    one.addStop({ name: 'A', location });
    await vi.waitFor(() => expect(stopNames(other)).toEqual(['A']));

    const deleted = one.trip()!.id;
    await one.deleteTrip(deleted);
    await vi.waitFor(() => {
      expect(other.trips().map((t) => t.id)).not.toContain(deleted);
      expect(other.trip()?.stops).toEqual([]);
    });
  });

  it('reports storage that is not available', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const store = await load();
    expect(store.error()).toContain('could not be opened');
    expect(store.trip()).toBeNull();
    await expect(store.createTrip()).rejects.toThrow();
    vi.unstubAllGlobals();
  });
});
