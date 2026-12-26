import { createStop, createTrip, parseTrip, type Stop } from '@roadtrip/core';
import * as Y from 'yjs';
import * as tripDoc from './trip-doc';

const stop = (name: string, init: Partial<Stop> = {}) =>
  createStop({ name, location: { lng: 1, lat: 2 }, ...init, id: name });

const trip = createTrip({
  now: '2026-01-01T00:00:00Z',
  stops: [
    stop('A', {
      links: [
        { id: 'l2', url: 'https://example.com/2' },
        { id: 'l1', url: 'https://example.com/1' },
      ],
      costs: [{ id: 'c', category: 'food', amount: 5 }],
    }),
    stop('B'),
    stop('C'),
    stop('D'),
  ],
});

function replica(source: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
}

/** Two editors who have both seen the trip. */
function pair(): [Y.Doc, Y.Doc] {
  const first = new Y.Doc();
  tripDoc.writeTrip(first, trip);
  return [first, replica(first)];
}

function merge(a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  expect(tripDoc.readTrip(a)).toEqual(tripDoc.readTrip(b));
  return tripDoc.readTrip(a)!;
}

const names = (value: { stops: readonly Stop[] }) => value.stops.map((s) => s.name).join('');

describe('trip document', () => {
  it('reads back what was written, frozen', () => {
    const [doc] = pair();
    const read = tripDoc.readTrip(doc)!;
    expect(read).toEqual(trip);
    expect(parseTrip(read)).toEqual(trip);
    expect(Object.isFrozen(read.stops[0].location)).toBe(true);
    expect(tripDoc.readTrip(new Y.Doc())).toBeNull();
  });

  it('moves and inserts stops at the requested position', () => {
    const [doc] = pair();
    tripDoc.moveStop(doc, 'D', 0);
    tripDoc.moveStop(doc, 'A', 2);
    tripDoc.insertStop(doc, stop('E'), 1);
    expect(names(tripDoc.readTrip(doc)!)).toBe('DEBAC');
    expect(tripDoc.moveStop(doc, 'D', -5)).toBe(false);
  });

  it('keeps a reorder and concurrent edits to the moved stop', () => {
    const [a, b] = pair();
    tripDoc.moveStop(a, 'A', 3);
    tripDoc.setStopFields(b, 'A', { note: 'camp here' });
    tripDoc.insertItem(b, 'A', 'links', { id: 'l3', url: 'https://example.com/3' } as never);
    const merged = merge(a, b);
    expect(names(merged)).toBe('BCDA');
    expect(merged.stops[3].note).toBe('camp here');
    expect(merged.stops[3].links.map((link) => link.id)).toEqual(['l2', 'l1', 'l3']);
  });

  it('neither loses nor duplicates stops under concurrent moves and inserts', () => {
    const [a, b] = pair();
    tripDoc.moveStop(a, 'B', 3);
    tripDoc.moveStop(b, 'B', 0);
    tripDoc.insertStop(a, stop('E'), 1);
    tripDoc.insertStop(b, stop('F'), 1);
    expect([...names(merge(a, b))].sort().join('')).toBe('ABCDEF');
  });

  it('can still insert between two stops that ended up with the same key', () => {
    const [doc] = pair();
    const stops = doc.getMap<Y.Map<unknown>>('stops');
    for (const id of ['A', 'B', 'C', 'D']) stops.get(id)!.set('order', 'm');
    tripDoc.insertStop(doc, stop('E'), 2);
    expect(names(tripDoc.readTrip(doc)!)).toBe('ABECD');
  });

  it('merges concurrent setting changes', () => {
    const [a, b] = pair();
    tripDoc.setSettings(a, { travelers: 4 });
    tripDoc.setSettings(b, { mpg: 40 });
    expect(merge(a, b).settings).toMatchObject({ travelers: 4, mpg: 40 });
  });

  it('stamps updatedAt only for real changes', () => {
    const [doc] = pair();
    const later = '2026-03-01T00:00:00Z';
    tripDoc.editTrip(doc, later, (d) => tripDoc.setStopFields(d, 'A', { note: '' }));
    expect(tripDoc.readTrip(doc)!.updatedAt).toBe(trip.updatedAt);
    tripDoc.editTrip(doc, later, (d) => tripDoc.removeStop(d, 'B'));
    expect(tripDoc.readTrip(doc)!.updatedAt).toBe(later);
  });

  it('never hands out a script link from another editor', () => {
    const [doc] = pair();
    tripDoc.setItemFields(doc, 'A', 'links', 'l1', { url: 'javascript:alert(1)' });
    expect(tripDoc.readTrip(doc)!.stops[0].links.map((link) => link.id)).toEqual(['l2']);
  });
});

describe('replaceTrip', () => {
  const filled = () => {
    const doc = new Y.Doc();
    tripDoc.writeTrip(doc, trip);
    return doc;
  };

  it('makes the document hold exactly the other version', () => {
    const [a, b, , d] = trip.stops;
    const next = parseTrip({
      ...trip,
      name: 'Changed',
      settings: { ...trip.settings, travelers: 4 },
      stops: [
        { ...d, note: 'first now', refuel: true },
        stop('E', { costs: [{ id: 'e', category: 'food', amount: 1 }] }),
        { ...a, links: [a.links[1], { id: 'l3', url: 'https://example.com/3' }], costs: [] },
        { ...b, name: 'Bee' },
      ],
    });
    const doc = filled();
    tripDoc.replaceTrip(doc, next);
    expect(parseTrip(tripDoc.readTrip(doc))).toEqual(next);
    // And back, which removes the optional fields that were added.
    tripDoc.replaceTrip(doc, parseTrip(trip));
    expect(parseTrip(tripDoc.readTrip(doc))).toEqual(parseTrip(trip));
  });

  it('writes nothing about what is the same, so edits made elsewhere survive', () => {
    const [mine, theirs] = [filled(), new Y.Doc()];
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine));
    tripDoc.setStopFields(theirs, 'B', { note: 'written elsewhere' });
    const current = tripDoc.readTrip(mine)!;
    tripDoc.replaceTrip(mine, parseTrip({ ...current, name: 'Changed' }));
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs));
    const merged = tripDoc.readTrip(mine)!;
    expect(merged.name).toBe('Changed');
    expect(merged.stops[1].note).toBe('written elsewhere');
  });
});
