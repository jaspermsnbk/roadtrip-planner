import { TestBed } from '@angular/core/testing';
import { TripDataError, createStop, createTrip, serializeTripFile } from '@roadtrip/core';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { StorageError, TripStorage } from './trip-storage';
import { TripStore } from './trip-store';

type RejectionListener = (reason: unknown, promise: Promise<unknown>) => void;
/** The little of Node's `process` used here; the specs are not typed for Node. */
declare const process: {
  listeners(event: 'unhandledRejection'): RejectionListener[];
  removeAllListeners(event: 'unhandledRejection'): void;
  on(event: 'unhandledRejection', listener: RejectionListener): void;
};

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

  it('adds a trip from outside as a new one, with all its stops', async () => {
    let store = await load();
    const source = createTrip({
      now: new Date().toISOString(),
      name: 'Imported',
      stops: ['A', 'B', 'C'].map((name) => createStop({ name, location })),
    });

    const id = await store.addTrip(source);
    expect(id).not.toBe(source.id);
    await expect(store.addTrip({ ...source, name: '' })).rejects.toThrow(TripDataError);

    store = await reload();
    expect(stopNames(store)).toEqual(['A', 'B', 'C']);
    expect(store.trips()).toHaveLength(2);
  });

  it('imports an exported trip as a new one', async () => {
    let store = await load();
    store.addStop({ name: 'A', location });
    const original = store.trip()!;
    const content = await store.exportTrip(original.id);

    const [imported] = await store.importBackup(content);
    expect(imported).not.toBe(original.id);
    expect(store.trips()).toHaveLength(2);
    store = await reload();
    expect(store.trip()).toEqual({ ...original, id: imported });
  });

  it('changes nothing when an imported file is invalid', async () => {
    const store = await load();
    const [trips, trip] = [store.trips(), store.trip()];
    await expect(store.importBackup('{"format":"other"}')).rejects.toThrow(TripDataError);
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

  let restoreRejections = () => undefined as void;
  afterEach(async () => {
    // Late rejections from the library arrive after the test body.
    await new Promise((resolve) => setTimeout(resolve, 20));
    restoreRejections();
    restoreRejections = () => undefined;
    vi.restoreAllMocks();
  });

  /** `y-indexeddb` leaves its own failed writes unhandled; ignore only those. */
  function ignoreAbortedWrites() {
    const original = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', (reason, promise) => {
      if (!/abort|transaction/i.test(String(reason))) {
        original.forEach((listener) => listener(reason, promise));
      }
    });
    restoreRejections = () => {
      process.removeAllListeners('unhandledRejection');
      original.forEach((listener) => process.on('unhandledRejection', listener));
    };
  }

  /** Aborts every transaction that adds data, as a full disk would. */
  function failWrites(only?: string) {
    ignoreAbortedWrites();
    const add = IDBObjectStore.prototype.add;
    return vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      const request = add.apply(this, args);
      if (!only || this.transaction.db.name === only) this.transaction.abort();
      return request;
    });
  }

  it('rejects create and import when the trip cannot be saved, leaving no entry', async () => {
    let store = await load();
    const before = store.trips();
    const content = serializeTripFile(createTrip({ now: '2026-01-01T00:00:00Z' }), '2026-01-01');
    const failing = failWrites();

    await expect(store.createTrip('Lost')).rejects.toThrow(StorageError);
    await expect(store.importBackup(content)).rejects.toThrow(StorageError);
    expect(store.trips()).toEqual(before);
    expect(store.trip()!.id).toBe(before[0].id);

    failing.mockRestore();
    store = await reload();
    expect(store.trips().map((t) => t.id)).toEqual(before.map((t) => t.id));
  });

  it('flags edits that were not saved and saves them once writing works again', async () => {
    let store = await load();
    const failing = failWrites();
    store.addStop({ name: 'A', location });
    await vi.waitFor(() => expect(store.unsaved()).toBe(true));
    await expect(store.renameTrip(store.trip()!.id, 'Utah')).rejects.toThrow(StorageError);

    failing.mockRestore();
    store.addStop({ name: 'B', location });
    await vi.waitFor(() => expect(store.unsaved()).toBe(false));
    store = await reload();
    expect(stopNames(store)).toEqual(['A', 'B']);
    expect(store.trip()!.name).toBe('Utah');
  });

  it('saves a kept trip as soon as it is reopened', async () => {
    let store = await load();
    const first = store.trip()!.id;
    const second = await store.createTrip('Second');
    const failing = failWrites(`roadtrip:trip:${second}`);
    store.addStop({ name: 'Precious', location });
    await store.openTrip(first);
    expect(store.unsaved()).toBe(true);

    failing.mockRestore();
    await store.openTrip(second);
    await vi.waitFor(() => expect(store.unsaved()).toBe(false));
    store = await reload();
    expect(stopNames(store)).toEqual(['Precious']);
  });

  it('can still delete when nothing can be written', async () => {
    let store = await load();
    const first = store.trip()!.id;
    const second = await store.createTrip('Second');
    const failing = failWrites();
    store = await reload();
    expect(store.error()).toBeNull();
    expect(store.trip()!.id).toBe(second);

    await store.deleteTrip(first);
    await store.deleteTrip(second);
    expect(store.trips()).toEqual([]);
    expect(store.trip()).toBeNull();
    expect(store.unsaved()).toBe(true);
    // The replacement that could not be saved is cleared up too.
    await vi.waitFor(async () => {
      const names = (await indexedDB.databases()).map((db) => db.name);
      expect(names).toEqual(['roadtrip:index']);
    });

    // The list on disk still has both; without their databases they are dropped.
    failing.mockRestore();
    store = await reload();
    expect(store.trips().map((t) => t.name)).toEqual(['Untitled trip']);
    expect([first, second]).not.toContain(store.trip()!.id);
  });

  it('unlists a trip with no database without ruling it out for good', async () => {
    let store = await load();
    const first = store.trip()!.id;
    vi.spyOn(indexedDB, 'databases').mockResolvedValueOnce([{ name: 'roadtrip:index' }]);
    store = await reload();
    expect(store.trips().map((t) => t.id)).not.toContain(first);
    const index = await new TripStorage(
      () => undefined,
      () => undefined,
    ).read('roadtrip:index');
    expect([...index.getMap('deleted').keys()]).toEqual([]);
  });

  it('loads when the browser cannot list its databases', async () => {
    let store = await load();
    const first = store.trip()!.id;
    vi.spyOn(indexedDB, 'databases').mockRejectedValueOnce(new Error('denied'));
    store = await reload();
    expect(store.error()).toBeNull();
    expect(store.trip()!.id).toBe(first);
  });

  it('asks before leaving only while a change is unsaved', async () => {
    const store = await load();
    const asks = () => {
      TestBed.tick();
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(asks()).toBe(false);

    const failing = failWrites();
    store.addStop({ name: 'A', location });
    await vi.waitFor(() => expect(store.unsaved()).toBe(true));
    expect(asks()).toBe(true);

    failing.mockRestore();
    store.addStop({ name: 'B', location });
    await vi.waitFor(() => expect(store.unsaved()).toBe(false));
    expect(asks()).toBe(false);
  });

  it('commits each edit at once, so that a reload does not drop it', async () => {
    const store = await load();
    const commit = vi.spyOn(IDBTransaction.prototype, 'commit');
    store.addStop({ name: 'A', location });
    expect(commit).toHaveBeenCalled();
  });

  it('does not count a discarded document as unsaved again when a retry is under way', async () => {
    const onUnsaved = vi.fn();
    const storage = new TripStorage(() => undefined, onUnsaved);
    const stored = await storage.load('roadtrip:trip:race');
    const failing = failWrites();
    stored.doc.getMap('meta').set('name', 'x');
    await vi.waitFor(() => expect(onUnsaved).toHaveBeenLastCalledWith(true));

    // As the retry timer would, just ahead of the delete.
    await Promise.all([stored.flush().catch(() => undefined), stored.close(true)]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onUnsaved).toHaveBeenLastCalledWith(false);
    failing.mockRestore();
    storage.dispose();
  });

  it('exports while changes cannot be saved', async () => {
    let store = await load();
    const first = store.trip()!.id;
    store.addStop({ name: 'Old', location });
    const second = await store.createTrip('Second');
    failWrites();
    store = await reload();
    store.addStop({ name: 'New', location });
    await vi.waitFor(() => expect(store.unsaved()).toBe(true));

    const open = JSON.parse(await store.exportTrip(second));
    expect(open.trip.stops).toMatchObject([{ name: 'New' }]);
    const closed = JSON.parse(await store.exportTrip(first));
    expect(closed.trip.stops).toMatchObject([{ name: 'Old' }]);
  });

  it('keeps unsaved edits through a trip switch and saves them later', async () => {
    let store = await load();
    const first = store.trip()!.id;
    const second = await store.createTrip('Second');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const failing = failWrites(`roadtrip:trip:${second}`);
    store.addStop({ name: 'Precious', location });
    await vi.waitFor(() => expect(store.unsaved()).toBe(true));

    await store.openTrip(first);
    const exported = JSON.parse(await store.exportTrip(second));
    expect(exported.trip.stops).toMatchObject([{ name: 'Precious' }]);
    await store.openTrip(second);
    expect(stopNames(store)).toEqual(['Precious']);
    // New trips go through the same release.
    await store.createTrip('Third');
    expect(store.unsaved()).toBe(true);

    failing.mockRestore();
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(store.unsaved()).toBe(false));
    vi.useRealTimers();
    store = await reload();
    await store.openTrip(second);
    expect(stopNames(store)).toEqual(['Precious']);
  });

  it('does not bring a deleted trip back when another tab saves it at the same time', async () => {
    // Holds messages between tabs, to make their changes concurrent.
    const held: (() => void)[] = [];
    const channels: FakeChannel[] = [];
    class FakeChannel extends EventTarget {
      constructor() {
        super();
        channels.push(this);
      }
      postMessage(data: unknown) {
        for (const other of channels.filter((c) => c !== this)) {
          held.push(() => other.dispatchEvent(new MessageEvent('message', { data })));
        }
      }
      close() {
        channels.splice(channels.indexOf(this), 1);
      }
    }
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    const one = await load();
    const id = one.trip()!.id;
    await one.createTrip('Open in both');
    const other = TestBed.runInInjectionContext(() => new TripStore());
    await other.ready;
    held.splice(0).forEach((deliver) => deliver());

    // Neither tab has seen the other's change yet, and Yjs lets the rename beat the delete.
    await other.renameTrip(id, 'Still here');
    await one.deleteTrip(id);
    held.splice(0).forEach((deliver) => deliver());

    for (const store of [one, other]) {
      expect(store.trips().map((t) => t.id)).not.toContain(id);
    }
    expect((await reload()).trips().map((t) => t.id)).not.toContain(id);
    vi.unstubAllGlobals();
  });

  it('leaves a trip from a newer version listed and untouched', async () => {
    let store = await load();
    const newer = store.trip()!.id;
    await store.createTrip('Current');
    const storage = new TripStorage(
      () => undefined,
      () => undefined,
    );
    const stored = await storage.load(`roadtrip:trip:${newer}`);
    stored.doc.getMap('meta').set('schemaVersion', 2);
    await stored.close();
    storage.dispose();

    store = await reload();
    expect(await store.openTrip(newer)).toBe(false);
    await expect(store.renameTrip(newer, 'X')).rejects.toThrow();
    await expect(store.exportTrip(newer)).rejects.toThrow();
    expect(store.trip()!.name).toBe('Current');
    expect(store.trips().map((t) => t.id)).toContain(newer);

    const check = new TripStorage(
      () => undefined,
      () => undefined,
    );
    const after = await check.load(`roadtrip:trip:${newer}`);
    expect(after.doc.getMap('meta').toJSON()).toMatchObject({
      schemaVersion: 2,
      name: 'Untitled trip',
    });
    await after.close();
    check.dispose();
  });

  it('renames and exports a trip that is not open', async () => {
    let store = await load();
    const first = store.trip()!.id;
    store.addStop({ name: 'A', location });
    const second = await store.createTrip('Second');

    await store.renameTrip(first, 'First');
    const file = JSON.parse(await store.exportTrip(first));
    expect(file.trip).toMatchObject({ id: first, name: 'First', stops: [{ name: 'A' }] });
    expect(store.trip()!.id).toBe(second);

    store = await reload();
    expect(store.trips().find((t) => t.id === first)).toMatchObject({ name: 'First' });
  });

  it('tells apart trips that share a name', async () => {
    const store = await load();
    await store.createTrip('Utah');
    await store.createTrip('Utah');
    await store.createTrip('Utah (1)');
    const labels = store.trips().map((t) => t.label);
    expect(labels.sort()).toEqual(['Untitled trip', 'Utah (1)', 'Utah (2)', 'Utah (3)']);
  });

  it('asks the browser to keep the data', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    Object.defineProperty(navigator, 'storage', { value: { persist }, configurable: true });
    await load();
    expect(persist).toHaveBeenCalled();
    Reflect.deleteProperty(navigator, 'storage');
  });

  it('gives up on storage that never opens', async () => {
    vi.spyOn(indexedDB, 'open').mockReturnValue({} as IDBOpenDBRequest);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const store = TestBed.inject(TripStore);
    await vi.advanceTimersByTimeAsync(10_000);
    await store.ready;
    expect(store.error()).toContain('could not be opened');
    vi.useRealTimers();
  });

  it('reports storage that is not available', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const store = await load();
    expect(store.error()).toContain('could not be opened');
    expect(store.trip()).toBeNull();
    await expect(store.createTrip()).rejects.toThrow();
    vi.unstubAllGlobals();
  });

  it('keeps two versions of a trip, with edits made meanwhile in the one on screen', async () => {
    const store = await load();
    const id = store.trip()!.id;
    store.addStop({ name: 'A', location });
    const next = { ...store.trip()!, name: 'Theirs', stops: [] };
    const forked = store.forkTrip(next, { id: 'copy', name: 'Mine' });
    store.addStop({ name: 'B', location });
    await forked;

    expect(store.trip()).toMatchObject({ id: 'copy', name: 'Mine' });
    expect(stopNames(store)).toEqual(['A', 'B']);
    expect((await store.readTrip(id))?.name).toBe('Theirs');
    // A save that was waiting for the trip on screen still finds it.
    expect(store.isOpen(id)).toBe(true);
    // Once another trip has been opened, the old id means only itself again.
    await store.openTrip(id);
    await store.openTrip('copy');
    expect(store.isOpen(id)).toBe(false);
    const after = await reload();
    expect(
      after
        .trips()
        .map((t) => t.name)
        .sort(),
    ).toEqual(['Mine', 'Theirs']);
  });

  it('replaces nothing when the copy of a trip cannot be saved', async () => {
    const store = await load();
    const before = store.trip()!;
    vi.spyOn(TripStorage.prototype, 'load').mockRejectedValueOnce(new StorageError());
    const next = { ...before, name: 'Theirs' };
    await expect(store.forkTrip(next, { id: 'copy', name: 'Mine' })).rejects.toThrow(StorageError);
    expect(store.trip()).toEqual(before);
    expect(store.trips().map((t) => t.id)).toEqual([before.id]);
  });
});
