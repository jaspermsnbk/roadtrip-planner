/**
 * The layout of one trip in a Yjs document, and every read and write of it. Pure apart from the
 * document passed in. See "Trip store" in spec/architecture.md before changing the layout.
 */
import {
  DEFAULT_TRIP_SETTINGS,
  TRIP_SCHEMA_VERSION,
  isWebUrl,
  type ReferenceLink,
  type Stop,
  type StopCost,
  type Trip,
  type TripSettings,
} from '@roadtrip/core';
import * as Y from 'yjs';
import { isOrderKey, keyBetween } from './order-key';

/** Entries keyed by id; each entry is a map of its fields plus `order`. */
type Collection = Y.Map<Y.Map<unknown>>;
export type ItemKind = 'links' | 'costs';
export type Item<K extends ItemKind> = K extends 'links' ? ReferenceLink : StopCost;
type Entry = { readonly id: string };

const meta = (doc: Y.Doc) => doc.getMap<unknown>('meta');
const settingsMap = (doc: Y.Doc) => doc.getMap<unknown>('settings');
const stopsMap = (doc: Y.Doc): Collection => doc.getMap<Y.Map<unknown>>('stops');

/** Sorted by order key, then id, so that every replica agrees even when two keys are equal. */
function sorted(collection: Collection): [string, Y.Map<unknown>][] {
  const key = (entry: [string, Y.Map<unknown>]) => String(entry[1].get('order'));
  return [...collection.entries()].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    if (x !== y) return x < y ? -1 : 1;
    return a[0] < b[0] ? -1 : 1;
  });
}

/** Writes only the fields that differ, so unrelated concurrent edits survive. */
function setFields(map: Y.Map<unknown>, fields: object): boolean {
  let changed = false;
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) {
      if (!map.has(key)) continue;
      map.delete(key);
    } else {
      if (map.has(key) && JSON.stringify(map.get(key)) === JSON.stringify(value)) continue;
      map.set(key, value);
    }
    changed = true;
  }
  return changed;
}

/** A key that puts an entry at `index` among `others`, re-keying them first if there is no room. */
function orderAt(others: [string, Y.Map<unknown>][], index: number): string {
  const key = (position: number) => others[position]?.[1].get('order') ?? null;
  const [before, next] = [key(index - 1), key(index)];
  const usable = (value: unknown) => value === null || isOrderKey(value);
  if (usable(before) && usable(next) && (before === null || next === null || before < next)) {
    return keyBetween(before as string | null, next as string | null);
  }
  let last: string | null = null;
  for (const [, entry] of others) {
    last = keyBetween(last, null);
    entry.set('order', last);
  }
  return orderAt(others, index);
}

const clampIndex = (index: number, length: number) =>
  Math.max(0, Math.min(Math.trunc(index) || 0, length));

/** Adds an entry. Ids must be new; an existing one is left alone. */
function insert(collection: Collection, { id, ...fields }: Entry, index = Infinity): boolean {
  if (collection.has(id)) return false;
  const others = sorted(collection);
  const order = orderAt(others, clampIndex(index, others.length));
  const entry = new Y.Map<unknown>();
  collection.set(id, entry);
  setFields(entry, { ...fields, order });
  return true;
}

function stopEntry({ links, costs, ...stop }: Stop): Entry & Record<string, unknown> {
  const items = (values: readonly Entry[]) => {
    const collection: Collection = new Y.Map();
    let order: string | null = null;
    // A map that is not in a document yet cannot be read, so keys are chained here.
    for (const { id, ...fields } of values) {
      order = keyBetween(order, null);
      collection.set(id, new Y.Map<unknown>(Object.entries({ ...fields, order })));
    }
    return collection;
  };
  return { ...stop, links: items(links), costs: items(costs) };
}

/** Fills an empty document. */
export function writeTrip(doc: Y.Doc, trip: Trip): void {
  doc.transact(() => {
    const { stops, settings, ...fields } = trip;
    setFields(meta(doc), fields);
    setFields(settingsMap(doc), settings);
    let order: string | null = null;
    for (const stop of stops) {
      order = keyBetween(order, null);
      const { id, ...values } = stopEntry(stop);
      const entry = new Y.Map<unknown>();
      stopsMap(doc).set(id, entry);
      setFields(entry, { ...values, order });
    }
  });
}

function readItems<T>(collection: unknown): T[] {
  if (!(collection instanceof Y.Map)) return [];
  return sorted(collection as Collection).map(([id, entry]) => {
    const { order: _, ...fields } = Object.fromEntries(entry.entries());
    return Object.freeze({ id, ...fields }) as T;
  });
}

function readStop(id: string, entry: Y.Map<unknown>): Stop {
  const { order: _, links, costs, location, ...fields } = Object.fromEntries(entry.entries());
  return Object.freeze({
    ...(fields as Pick<Stop, 'name' | 'overnight' | 'note' | 'visitMinutes'>),
    id,
    location: Object.freeze({ ...(location as Stop['location']) }),
    // Another editor's data is not trusted: never hand out a script link.
    links: Object.freeze(readItems<ReferenceLink>(links).filter((link) => isWebUrl(link.url))),
    costs: Object.freeze(readItems<StopCost>(costs)),
  });
}

/** An immutable snapshot; null if the document holds no trip. */
export function readTrip(doc: Y.Doc): Trip | null {
  const fields = meta(doc);
  const id = fields.get('id');
  if (typeof id !== 'string' || fields.get('schemaVersion') !== TRIP_SCHEMA_VERSION) return null;
  return Object.freeze({
    schemaVersion: TRIP_SCHEMA_VERSION,
    id,
    name: String(fields.get('name')),
    createdAt: String(fields.get('createdAt')),
    updatedAt: String(fields.get('updatedAt')),
    settings: Object.freeze({
      ...DEFAULT_TRIP_SETTINGS,
      ...(Object.fromEntries(settingsMap(doc).entries()) as Partial<TripSettings>),
    }),
    stops: Object.freeze(sorted(stopsMap(doc)).map(([stopId, entry]) => readStop(stopId, entry))),
  });
}

/** Makes `map` hold `fields` and nothing else. */
function replaceFields(map: Y.Map<unknown>, fields: object): void {
  const wanted = fields as Record<string, unknown>;
  for (const key of [...map.keys()]) if (wanted[key] === undefined) map.delete(key);
  setFields(map, wanted);
}

/**
 * Makes `collection` hold `items` in this order, writing only what differs, so that edits made at
 * the same time elsewhere to other things survive. `update` rewrites an entry that is kept.
 */
function replaceEntries<T extends Entry>(
  collection: Collection,
  items: readonly T[],
  update: (entry: Y.Map<unknown>, item: T) => void,
  add: (item: T) => Entry,
): void {
  const wanted = new Set(items.map(({ id }) => id));
  for (const id of [...collection.keys()]) if (!wanted.has(id)) collection.delete(id);
  for (const item of items) {
    const entry = collection.get(item.id);
    if (entry) update(entry, item);
    else insert(collection, add(item));
  }
  const order = sorted(collection).map(([id]) => id);
  if (order.every((id, index) => id === items[index].id)) return;
  let key: string | null = null;
  for (const { id } of items) {
    key = keyBetween(key, null);
    collection.get(id)!.set('order', key);
  }
}

/** Makes the document hold `trip`, a parsed trip with the same id, as when another version wins. */
export function replaceTrip(doc: Y.Doc, trip: Trip): void {
  doc.transact(() => {
    const { stops, settings, ...fields } = trip;
    setFields(meta(doc), fields);
    replaceFields(settingsMap(doc), settings);
    replaceEntries(
      stopsMap(doc),
      stops,
      (entry, { id: _, links, costs, ...stop }) => {
        for (const key of [...entry.keys()]) {
          if (!(key in stop) && !['order', 'links', 'costs'].includes(key)) entry.delete(key);
        }
        setFields(entry, stop);
        for (const [kind, items] of [
          ['links', links],
          ['costs', costs],
        ] as const) {
          let collection = entry.get(kind) as Collection | undefined;
          if (!(collection instanceof Y.Map)) entry.set(kind, (collection = new Y.Map()));
          replaceEntries<Entry>(
            collection,
            items,
            (old, { id: __, ...values }) => {
              for (const key of [...old.keys()]) {
                if (!(key in values) && key !== 'order') old.delete(key);
              }
              setFields(old, values);
            },
            (item) => item,
          );
        }
      },
      stopEntry,
    );
  });
}

/** Runs `change` as one transaction and stamps `updatedAt` if it reports a change. */
export function editTrip(doc: Y.Doc, now: string, change: (doc: Y.Doc) => boolean): void {
  doc.transact(() => {
    if (change(doc)) meta(doc).set('updatedAt', now);
  });
}

export const setName = (doc: Y.Doc, name: string) => setFields(meta(doc), { name });

export const setSettings = (doc: Y.Doc, patch: Partial<TripSettings>) =>
  setFields(settingsMap(doc), patch);

export const insertStop = (doc: Y.Doc, stop: Stop, index?: number) =>
  insert(stopsMap(doc), stopEntry(stop), index);

export function setStopFields(
  doc: Y.Doc,
  stopId: string,
  patch: Partial<Omit<Stop, 'id' | 'links' | 'costs'>>,
): boolean {
  const entry = stopsMap(doc).get(stopId);
  return !!entry && setFields(entry, patch);
}

/** Changes only the stop's order key, so edits made elsewhere to any stop are kept. */
export function moveStop(doc: Y.Doc, stopId: string, toIndex: number): boolean {
  const all = sorted(stopsMap(doc));
  const from = all.findIndex(([id]) => id === stopId);
  if (from < 0) return false;
  const [[, entry]] = all.splice(from, 1);
  const to = clampIndex(toIndex, all.length);
  if (to === from) return false;
  entry.set('order', orderAt(all, to));
  return true;
}

export function removeStop(doc: Y.Doc, stopId: string): boolean {
  const stops = stopsMap(doc);
  if (!stops.has(stopId)) return false;
  stops.delete(stopId);
  return true;
}

const items = (doc: Y.Doc, stopId: string, kind: ItemKind) =>
  stopsMap(doc).get(stopId)?.get(kind) as Collection | undefined;

export function insertItem(doc: Y.Doc, stopId: string, kind: ItemKind, item: Entry): boolean {
  const collection = items(doc, stopId, kind);
  return !!collection && insert(collection, item);
}

export function setItemFields(
  doc: Y.Doc,
  stopId: string,
  kind: ItemKind,
  itemId: string,
  patch: object,
): boolean {
  const entry = items(doc, stopId, kind)?.get(itemId);
  return !!entry && setFields(entry, patch);
}

export function removeItem(doc: Y.Doc, stopId: string, kind: ItemKind, itemId: string): boolean {
  const collection = items(doc, stopId, kind);
  if (!collection?.has(itemId)) return false;
  collection.delete(itemId);
  return true;
}
