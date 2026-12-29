import { DOCUMENT, DestroyRef, Service, effect, inject, signal } from '@angular/core';
import {
  TripDataError,
  createId,
  createStop,
  createTrip,
  parseCost,
  parseLink,
  parseSettings,
  parseStop,
  parseTrip,
  parseBackupFile,
  parseTripName,
  serializeTripFile,
  type LngLat,
  type ReferenceLink,
  type Stop,
  type StopCost,
  type Trip,
  type TripSettings,
} from '@roadtrip/core';
import * as Y from 'yjs';
import { OfflineMap } from '../offline/offline-map';
import { SavedRoutes } from '../offline/saved-routes';
import * as tripDoc from './trip-doc';
import { StorageError, TripStorage, fromOtherTab, type StoredDoc } from './trip-storage';

export interface TripSummary {
  readonly id: string;
  readonly name: string;
  /** The name, numbered when another trip has the same one. Use it to tell trips apart. */
  readonly label: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly stopCount: number;
}

export type StopInit = { name: string; location: LngLat } & Partial<Omit<Stop, 'id'>>;
/** Links and costs have their own methods, so that concurrent edits to them are not overwritten. */
export type StopPatch = Partial<Omit<Stop, 'id' | 'links' | 'costs'>>;

const INDEX_DB = 'roadtrip:index';
const tripDb = (id: string) => `roadtrip:trip:${id}`;
const LAST_TRIP_KEY = 'roadtrip:last-trip';
const DEFAULT_NAME = 'Untitled trip';

type Summary = Omit<TripSummary, 'id' | 'label'>;

const now = () => new Date().toISOString();
const summaries = (index: StoredDoc) => index.doc.getMap<Summary>('trips');
/**
 * Ids of deleted trips. Another tab saving a summary while a trip is deleted wins over the delete,
 * so this is what keeps it gone.
 */
const tombstones = (index: StoredDoc) => index.doc.getMap<boolean>('deleted');
const isListed = (index: StoredDoc, id: string) =>
  summaries(index).has(id) && !tombstones(index).has(id);

/** Numbers trips that share a name, oldest first. */
function labelled(trips: readonly Omit<TripSummary, 'label'>[]): TripSummary[] {
  const count = new Map<string, number>();
  for (const { name } of trips) count.set(name, (count.get(name) ?? 0) + 1);
  const taken = new Set(trips.filter(({ name }) => count.get(name) === 1).map((t) => t.name));
  const labels = new Map<string, string>();
  for (const { id, name } of [...trips].reverse()) {
    let label = name;
    if (count.get(name)! > 1) {
      for (let n = 1; taken.has((label = `${name} (${n})`)); n++);
      taken.add(label);
    }
    labels.set(id, label);
  }
  return trips.map((trip) => ({ ...trip, label: labels.get(trip.id)! }));
}

function summarize({ name, createdAt, updatedAt, stops }: Trip): Summary {
  return { name, createdAt, updatedAt, stopCount: stops.length };
}

/**
 * The trips saved in this browser and the one being edited. Edits apply at once and save
 * themselves; those that break the trip rules throw `TripDataError` and change nothing.
 */
@Service()
export class TripStore {
  private readonly savedRoutes = inject(SavedRoutes);
  private readonly offlineMap = inject(OfflineMap);
  private readonly storage = new TripStorage(
    (name) => this.onDeletedElsewhere(name),
    (unsaved) => this.unsavedState.set(unsaved),
  );
  private index: StoredDoc | null = null;
  private current: StoredDoc | null = null;
  /** Stops following the open document, which may live on until it is saved. */
  private detach: (() => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** Trips that `forkTrip` moved to another id while open, until another trip is opened. */
  private readonly movedTo = new Map<string, string>();

  private readonly unsavedState = signal(false);
  private readonly tripsState = signal<readonly TripSummary[]>([]);
  private readonly tripState = signal<Trip | null>(null);
  private readonly errorState = signal<string | null>(null);

  /** Newest trip first, so that editing one does not move it. */
  readonly trips = this.tripsState.asReadonly();
  /** The open trip; null only while loading, or if storage failed. */
  readonly trip = this.tripState.asReadonly();
  /** Set when the browser cannot store trips. */
  readonly error = this.errorState.asReadonly();
  /** True while some change has not reached storage, so a reload would lose it. */
  readonly unsaved = this.unsavedState.asReadonly();
  /** Settles when the saved trips have loaded. Never rejects; see `error`. */
  readonly ready: Promise<void>;

  constructor() {
    this.ready = this.enqueue(() => this.start()).catch(() => {
      this.errorState.set(
        'Your trips could not be opened. Check that this browser allows sites to store data.',
      );
    });
    this.warnBeforeLeaving();
    inject(DestroyRef).onDestroy(() => {
      this.storage.dispose();
      void this.current?.close();
      void this.index?.close();
    });
  }

  /** The open trip's Yjs document, for sync providers. Replaced when another trip is opened. */
  get doc(): Y.Doc | null {
    return this.current?.doc ?? null;
  }

  // Trips

  /** Creates a trip, opens it and resolves with its id. */
  createTrip(name = DEFAULT_NAME): Promise<string> {
    return this.task(async () => {
      const trip = createTrip({ now: now(), name: parseTripName(name.trim()) });
      await this.save(trip);
      return trip.id;
    });
  }

  /** Resolves false if there is no such trip. */
  openTrip(id: string): Promise<boolean> {
    return this.task(() => this.switchTo(id));
  }

  renameTrip(id: string, name: string): Promise<void> {
    return this.task(async () => {
      const trimmed = parseTripName(name.trim());
      await this.withTrip(id, (doc) =>
        tripDoc.editTrip(doc, now(), (d) => tripDoc.setName(d, trimmed)),
      );
      await this.requireIndex().flush();
    });
  }

  /**
   * Deletes for good. If the open trip goes, another is opened or a new one made. Works with
   * storage full: removing the trip's database needs no space and frees some.
   */
  deleteTrip(id: string): Promise<void> {
    return this.task(async () => {
      const index = this.requireIndex();
      this.unlist(id);
      const wasOpen = this.tripState()?.id === id;
      if (wasOpen) await this.release(true);
      const recorded = await index.flush().then(
        () => true,
        () => false,
      );
      await this.storage.delete(tripDb(id));
      await this.savedRoutes.forget(id);
      await this.offlineMap.forget(id);
      // Try again with the space just freed. Failing that, it is retried, and a listed trip
      // without a database is dropped on the next start.
      if (!recorded) await index.flush().catch(() => undefined);
      // The deletion stands even if there is no room for a replacement trip.
      if (wasOpen) await this.openAny().catch(() => undefined);
    });
  }

  /** The contents of a backup file for one trip. Works while changes cannot be saved. */
  exportTrip(id: string): Promise<string> {
    return this.task(async () => {
      if (!isListed(this.requireIndex(), id)) throw new Error('That trip no longer exists');
      const doc = this.tripState()?.id === id ? this.current!.doc : null;
      const trip = tripDoc.readTrip(doc ?? (await this.storage.read(tripDb(id))));
      if (!trip) throw new Error('That trip could not be read');
      return serializeTripFile(trip, now());
    });
  }

  /**
   * Adds the trips in a backup file as new trips, opens the last and resolves with their ids. It
   * never replaces a saved trip. An invalid file throws `TripDataError` and changes nothing.
   */
  importBackup(content: string): Promise<string[]> {
    return this.task(async () => {
      const ids: string[] = [];
      for (const parsed of parseBackupFile(content)) {
        const trip = { ...parsed, id: createId() };
        await this.save(trip);
        ids.push(trip.id);
      }
      return ids;
    });
  }

  /**
   * Adds a trip from outside, such as an imported GPX file, as a new trip, opens it and resolves
   * with its id. All its stops are written at once. Invalid data throws `TripDataError`.
   */
  addTrip(trip: Trip): Promise<string> {
    return this.task(async () => {
      const added = { ...parseTrip(trip), id: createId() };
      await this.save(added);
      return added.id;
    });
  }

  /**
   * Stores a trip that others are editing, with its document history so that later changes merge,
   * opens it and resolves with its id. The caller has checked the update. Refuses a trip that is
   * already saved here: merging into it would send its contents to the others.
   */
  joinTrip(update: Uint8Array): Promise<string> {
    return this.task(async () => {
      const fill = (doc: Y.Doc) => Y.applyUpdate(doc, update);
      const scratch = new Y.Doc();
      fill(scratch);
      const trip = tripDoc.readTrip(scratch);
      if (!trip) throw new TripDataError('the trip cannot be read');
      const index = this.requireIndex();
      if (isListed(index, trip.id)) throw new Error('That trip is already saved here');
      // Joining again after deleting it is wanted.
      tombstones(index).delete(trip.id);
      await this.save(trip, fill);
      return trip.id;
    });
  }

  // For saving to an account (T35)

  /** A saved trip as it is now, or null if there is none that can be read. */
  readTrip(id: string): Promise<Trip | null> {
    return this.task(async () => {
      if (!isListed(this.requireIndex(), id)) return null;
      const doc = this.tripState()?.id === id ? this.current!.doc : null;
      return tripDoc.readTrip(doc ?? (await this.storage.read(tripDb(id))));
    });
  }

  /**
   * True when the open trip is `id`, or is what was on screen as `id` until `forkTrip` moved it
   * and has stayed open since. A save that waited must still reach it.
   */
  isOpen(id: string | undefined): boolean {
    for (let next = id; next; next = this.movedTo.get(next)) {
      if (this.tripState()?.id === next) return true;
    }
    return false;
  }

  /** True once the trip has been deleted here or in another tab. */
  isDeleted(id: string): boolean {
    return !!this.index && tombstones(this.index).has(id);
  }

  /**
   * Stores a trip under its own id and opens it. Refuses one already saved here. The caller has
   * parsed it.
   */
  addAccountTrip(trip: Trip): Promise<void> {
    return this.task(async () => {
      const index = this.requireIndex();
      if (isListed(index, trip.id)) throw new Error('That trip is already saved here');
      tombstones(index).delete(trip.id);
      await this.save(trip);
    });
  }

  /**
   * Replaces a saved trip's contents with `next`, a parsed trip with the same id, unless
   * `unchanged` says it is no longer what the caller looked at. Resolves true if replaced.
   */
  replaceTrip(next: Trip, unchanged: (current: Trip) => boolean): Promise<boolean> {
    return this.task(async () => {
      let replaced = false;
      await this.withTrip(next.id, (doc, current) => {
        // In one step with the check, so that no edit falls between them.
        replaced = unchanged(current);
        if (replaced) tripDoc.replaceTrip(doc, next);
      });
      return replaced;
    });
  }

  /**
   * Keeps two versions of a trip: what is saved here moves to a new trip, and `next` takes its
   * place under the old id. If it was open, the new trip is, so that what is on screen stays. Edits
   * made while this runs go to the new trip. Nothing is replaced if the copy cannot be saved.
   */
  forkTrip(next: Trip, copy: { readonly id: string; readonly name: string }): Promise<void> {
    return this.task(async () => {
      if (!isListed(this.requireIndex(), next.id)) throw new Error('That trip no longer exists');
      const open = this.tripState()?.id === next.id ? this.current : null;
      const original = open ?? (await this.storage.load(tripDb(next.id)));
      const mine = () => {
        const trip = tripDoc.readTrip(original.doc);
        if (!trip) throw new Error('That trip could not be read');
        return { ...trip, ...copy };
      };
      let added: StoredDoc | undefined;
      try {
        let written = mine();
        added = await this.create(written);
        // Edits made while the copy was being stored.
        for (let latest = mine(); JSON.stringify(latest) !== JSON.stringify(written);) {
          tripDoc.replaceTrip(added.doc, latest);
          written = latest;
          await added.flush();
          latest = mine();
        }
      } catch (error) {
        await added?.close(true);
        summaries(this.requireIndex()).delete(copy.id);
        void this.storage.delete(tripDb(copy.id)).catch(() => undefined);
        if (!open) await original.close();
        throw error;
      }
      // No waiting between the last comparison above and this, so no edit is left behind.
      if (open) {
        this.detach?.();
        this.current = null;
        this.movedTo.set(next.id, copy.id);
        this.attach(added);
      }
      tripDoc.replaceTrip(original.doc, next);
      this.updateSummary(next);
      try {
        await original.flush();
      } finally {
        await original.close();
        if (!open) await added.close();
      }
    });
  }

  // Edits to the open trip

  rename(name: string): void {
    const trimmed = parseTripName(name.trim());
    this.edit((doc) => tripDoc.setName(doc, trimmed));
  }

  updateSettings(patch: Partial<TripSettings>): void {
    const settings = parseSettings({ ...this.requireTrip().settings, ...patch });
    const changed = Object.fromEntries(
      Object.keys(patch).map((key) => [key, settings[key as keyof TripSettings]]),
    );
    this.edit((doc) => tripDoc.setSettings(doc, changed));
  }

  /** Appends, or inserts before the stop now at `index`. Returns the new stop's id. */
  addStop(init: StopInit, index?: number): string {
    const stop = parseStop(createStop({ ...init, id: createId() }));
    this.edit((doc) => tripDoc.insertStop(doc, stop, index));
    return stop.id;
  }

  updateStop(stopId: string, patch: StopPatch): void {
    const stop = this.findStop(stopId);
    if (!stop) return;
    const parsed = parseStop({ ...stop, ...patch, id: stopId });
    const changed = Object.fromEntries(
      Object.keys(patch)
        .filter((key) => key !== 'id' && key !== 'links' && key !== 'costs')
        .map((key) => [key, parsed[key as keyof StopPatch]]),
    );
    this.edit((doc) => tripDoc.setStopFields(doc, stopId, changed));
  }

  /** Moves a stop so that it ends up at position `toIndex`. */
  moveStop(stopId: string, toIndex: number): void {
    this.edit((doc) => tripDoc.moveStop(doc, stopId, toIndex));
  }

  removeStop(stopId: string): void {
    this.edit((doc) => tripDoc.removeStop(doc, stopId));
  }

  addLink(stopId: string, link: Omit<ReferenceLink, 'id'>): string {
    return this.addItem(stopId, 'links', parseLink({ ...link, id: createId() }));
  }

  /** Pass `title: undefined` to clear the title. */
  updateLink(stopId: string, linkId: string, patch: Partial<Omit<ReferenceLink, 'id'>>): void {
    this.updateItem(stopId, 'links', linkId, patch, parseLink);
  }

  removeLink(stopId: string, linkId: string): void {
    this.edit((doc) => tripDoc.removeItem(doc, stopId, 'links', linkId));
  }

  addCost(stopId: string, cost: Omit<StopCost, 'id'>): string {
    return this.addItem(stopId, 'costs', parseCost({ ...cost, id: createId() }));
  }

  /** Pass `label: undefined` to clear the label. */
  updateCost(stopId: string, costId: string, patch: Partial<Omit<StopCost, 'id'>>): void {
    this.updateItem(stopId, 'costs', costId, patch, parseCost);
  }

  removeCost(stopId: string, costId: string): void {
    this.edit((doc) => tripDoc.removeItem(doc, stopId, 'costs', costId));
  }

  // Internals

  private addItem(stopId: string, kind: tripDoc.ItemKind, item: { id: string }): string {
    if (!this.findStop(stopId)) throw new TripDataError('stop does not exist');
    this.edit((doc) => tripDoc.insertItem(doc, stopId, kind, item));
    return item.id;
  }

  private updateItem<K extends tripDoc.ItemKind>(
    stopId: string,
    kind: K,
    itemId: string,
    patch: object,
    parse: (value: unknown) => tripDoc.Item<K>,
  ): void {
    const item = this.findStop(stopId)?.[kind].find(({ id }) => id === itemId);
    if (!item) return;
    const parsed = new Map(Object.entries(parse({ ...item, ...patch, id: itemId })));
    const changed = Object.fromEntries(
      Object.keys(patch)
        .filter((key) => key !== 'id')
        .map((key) => [key, parsed.get(key)]),
    );
    this.edit((doc) => tripDoc.setItemFields(doc, stopId, kind, itemId, changed));
  }

  private requireTrip(): Trip {
    const trip = this.tripState();
    if (!trip) throw new Error('No trip is open');
    return trip;
  }

  private findStop(stopId: string): Stop | undefined {
    return this.requireTrip().stops.find((stop) => stop.id === stopId);
  }

  private requireIndex(): StoredDoc {
    if (!this.index) throw new Error('Trip storage is not available');
    return this.index;
  }

  private edit(change: (doc: Y.Doc) => boolean): void {
    this.requireTrip();
    tripDoc.editTrip(this.current!.doc, now(), change);
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Runs after loading and any earlier task, one at a time. */
  private task<T>(run: () => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.requireIndex();
      return run();
    });
  }

  /**
   * Has the browser ask before a reload or close would lose a change. Listening only then keeps the
   * page eligible for the back/forward cache the rest of the time.
   */
  private warnBeforeLeaving(): void {
    const view = inject(DOCUMENT).defaultView;
    effect((onCleanup) => {
      if (!view || !this.unsaved()) return;
      const warn = (event: BeforeUnloadEvent) => event.preventDefault();
      view.addEventListener('beforeunload', warn);
      onCleanup(() => view.removeEventListener('beforeunload', warn));
    });
  }

  private async start(): Promise<void> {
    // Asks the browser not to evict trips when space runs low. Best effort.
    void navigator.storage?.persist?.().catch(() => false);
    const index = await this.storage.load(INDEX_DB);
    index.doc.on('update', () => this.publishTrips());
    this.index = index;
    await this.dropMissing();
    this.publishTrips();
    const last = readLastTrip();
    if (!last || !(await this.switchTo(last))) await this.openAny();
  }

  /**
   * Unlists trips whose database is gone: deleted when the list could not be updated. If the
   * browser's list of databases was wrong, a later start does not list the trip again, though its
   * database stays. No tombstone, so joining it or adding it from the account still can.
   */
  private async dropMissing(): Promise<void> {
    if (typeof indexedDB.databases !== 'function') return;
    // Listed first: a trip is stored before it is listed.
    const listed = [...summaries(this.requireIndex()).keys()];
    let databases: IDBDatabaseInfo[];
    try {
      databases = await indexedDB.databases();
    } catch {
      // Only tidying up: the trips load without it.
      return;
    }
    const stored = new Set(databases.map(({ name }) => name));
    for (const id of listed) {
      if (!stored.has(tripDb(id))) summaries(this.requireIndex()).delete(id);
    }
  }

  private async openAny(): Promise<void> {
    for (const { id } of this.tripsState()) {
      if (await this.switchTo(id)) return;
    }
    await this.save(createTrip({ now: now(), name: DEFAULT_NAME }));
  }

  private publishTrips(): void {
    const index = this.requireIndex();
    const trips = [...summaries(index).entries()]
      .filter(([id]) => !tombstones(index).has(id))
      .map(([id, summary]) => ({ id, ...summary }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    this.tripsState.set(labelled(trips));
  }

  private unlist(id: string): void {
    const index = this.requireIndex();
    index.doc.transact(() => {
      tombstones(index).set(id, true);
      summaries(index).delete(id);
    });
  }

  /** Stores a new trip, lists it and opens it. */
  private async save(trip: Trip, fill?: (doc: Y.Doc) => void): Promise<void> {
    const stored = await this.create(trip, fill);
    await this.release();
    this.attach(stored);
  }

  /** Stores a new trip and lists it. If it cannot be saved, leaves no trace of it. */
  private async create(
    trip: Trip,
    fill = (doc: Y.Doc) => tripDoc.writeTrip(doc, trip),
  ): Promise<StoredDoc> {
    const index = this.requireIndex();
    const name = tripDb(trip.id);
    let stored: StoredDoc | undefined;
    try {
      stored = await this.storage.load(name, true);
      fill(stored.doc);
      await stored.flush();
      summaries(index).set(trip.id, summarize(trip));
      await index.flush();
    } catch (error) {
      summaries(index).delete(trip.id);
      await stored?.close(true);
      // Not awaited: clearing up must not hold up the failure.
      void this.storage.delete(name).catch(() => undefined);
      throw error instanceof StorageError ? error : new StorageError();
    }
    return stored;
  }

  private async switchTo(id: string): Promise<boolean> {
    if (this.tripState()?.id === id) return true;
    if (!isListed(this.requireIndex(), id)) return false;
    const stored = await this.storage.load(tripDb(id));
    if (!tripDoc.readTrip(stored.doc)) {
      // Nothing readable: empty, or written by a newer version. Leave it listed and stored.
      await stored.close();
      return false;
    }
    await this.release();
    this.attach(stored);
    return true;
  }

  private attach(stored: StoredDoc): void {
    this.current = stored;
    const publish = (trip: Trip) => {
      this.tripState.set(trip);
      writeLastTrip(trip.id);
    };
    const onUpdate = (_: Uint8Array, origin: unknown) => {
      const trip = tripDoc.readTrip(stored.doc);
      if (!trip) return;
      publish(trip);
      // The tab that made the edit updates the list.
      if (!fromOtherTab(origin)) this.updateSummary(trip);
    };
    stored.doc.on('update', onUpdate);
    this.detach = () => stored.doc.off('update', onUpdate);
    const trip = tripDoc.readTrip(stored.doc)!;
    publish(trip);
    this.updateSummary(trip);
  }

  /** Never re-adds a trip that was deleted meanwhile. */
  private updateSummary(trip: Trip): void {
    const index = this.requireIndex();
    if (!isListed(index, trip.id)) return;
    const map = summaries(index);
    const summary = summarize(trip);
    const old = map.get(trip.id);
    if (old && JSON.stringify(old) !== JSON.stringify(summary)) map.set(trip.id, summary);
  }

  private async release(discard = false): Promise<void> {
    const stored = this.current;
    this.detach?.();
    this.detach = null;
    this.current = null;
    this.tripState.set(null);
    this.movedTo.clear();
    await stored?.close(discard);
  }

  /** Applies `use` to a saved trip, open or not. */
  private async withTrip(id: string, use: (doc: Y.Doc, trip: Trip) => void): Promise<void> {
    if (!isListed(this.requireIndex(), id)) throw new Error('That trip no longer exists');
    const open = this.tripState()?.id === id ? this.current : null;
    const stored = open ?? (await this.storage.load(tripDb(id)));
    try {
      const trip = tripDoc.readTrip(stored.doc);
      if (!trip) throw new Error('That trip could not be read');
      use(stored.doc, trip);
      // For the open trip, its update listener has done this.
      if (!open) this.updateSummary(tripDoc.readTrip(stored.doc)!);
      await stored.flush();
    } finally {
      if (!open) await stored.close();
    }
  }

  private onDeletedElsewhere(name: string): void {
    void this.enqueue(async () => {
      const open = this.current;
      if (open?.name !== name) return;
      const id = this.tripState()!.id;
      // The other tab has recorded the deletion; only this tab's open copy is left.
      this.unlist(id);
      await this.release(true);
      await this.openAny();
    });
  }
}

/** `localStorage` can be missing or blocked; forgetting the last trip is harmless. */
function readLastTrip(): string | null {
  try {
    return localStorage.getItem(LAST_TRIP_KEY);
  } catch {
    return null;
  }
}

function writeLastTrip(id: string): void {
  try {
    localStorage.setItem(LAST_TRIP_KEY, id);
  } catch {
    // Not essential.
  }
}
