import { createStop, createTrip, type Trip } from '@roadtrip/core';
import * as Y from 'yjs';
import {
  fromBase64,
  toBase64,
  type Activity,
  type SyncResponse,
} from '../../roadtrip-planner/src/app/features/coediting/protocol';
import { inspectUpdates } from '../../roadtrip-planner/src/app/features/coediting/inspect-update';
import {
  SyncSession,
  type SyncStatus,
} from '../../roadtrip-planner/src/app/features/coediting/sync-session';
import * as tripDoc from '../../roadtrip-planner/src/app/features/trips/trip-doc';
import { describeChanges } from './activity';
import { createApp } from './app';
import { MergeGuard } from './merge-guard';
import { readConfig } from './config';
import { Store } from './store';
import { Upstream } from './upstream';

const NOW = '2026-12-20T12:00:00.000Z';
const DENVER = { name: 'Denver', location: { lng: -104.99, lat: 39.739 } };
const MOAB = { name: 'Moab', location: { lng: -109.55, lat: 38.573 } };
const VEGAS = { name: 'Vegas', location: { lng: -115.14, lat: 36.17 } };

const trip = (): Trip =>
  createTrip({ now: NOW, id: 'trip-1', stops: [createStop({ ...DENVER, id: 'denver' })] });

const docOf = (value: Trip) => {
  const doc = new Y.Doc();
  tripDoc.writeTrip(doc, value);
  return doc;
};
const encoded = (doc: Y.Doc) => toBase64(Y.encodeStateAsUpdate(doc));

type Room = { id: string; key: string; owner: string };

/** Fake timers would expire the guard's time limit before its real thread could answer. */
const NO_GUARD = {
  turn: (_: string, work: (trial: () => Promise<void>) => unknown) => work(async () => undefined),
} as unknown as MergeGuard;

function setUp(env: Record<string, string> = {}, guard?: MergeGuard) {
  const config = readConfig({ CORS_ORIGINS: 'http://app.test', ...env });
  const rooms = new Store(':memory:', config.maxStorageBytes);
  const app = createApp({
    config,
    store: rooms,
    upstream: new Upstream('test'),
    guard,
    remoteAddress: () => '203.0.113.7',
    now: () => new Date(NOW),
  });
  const call = (method: string, path: string, body?: unknown, secret?: string) =>
    app.request(path, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
      },
      body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body),
    });
  const create = async (doc = docOf(trip()), name = 'Ana') => {
    const response = await call('POST', '/api/rooms', { name, update: encoded(doc) });
    expect(response.status).toBe(201);
    return (await response.json()) as Room;
  };
  const sync = (room: Room, body: object = {}, key = room.key) =>
    call('POST', `/api/rooms/${room.id}/sync`, { sv: toBase64(new Uint8Array([0])), ...body }, key);
  const pull = async (room: Room) => {
    const response = await sync(room);
    const answer = (await response.json()) as SyncResponse;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, fromBase64(answer.update));
    return { doc, trip: tripDoc.readTrip(doc)!, ...answer };
  };
  return { app, store: rooms, call, create, sync, pull };
}

/** Sends what `change` does to the room's current document, as a client would. */
async function push(
  server: ReturnType<typeof setUp>,
  room: Room,
  change: (doc: Y.Doc) => void,
  name = 'Ben',
) {
  const { doc, sv } = await server.pull(room);
  change(doc);
  const update = toBase64(Y.encodeStateAsUpdate(doc, fromBase64(sv)));
  return server.sync(room, { name, update });
}

describe('co-editing rooms', () => {
  it('gives each room unguessable secrets and stores only their hashes', async () => {
    const server = setUp();
    const [a, b] = [await server.create(), await server.create()];
    expect(a.id).toMatch(/^[\w-]{22}$/);
    expect(a.key).toMatch(/^[\w-]{43}$/);
    expect(a.owner).toMatch(/^[\w-]{43}$/);
    expect(new Set([a.id, a.key, a.owner, b.id, b.key, b.owner]).size).toBe(6);
    const stored = JSON.stringify(server.store.roomContent(a.id));
    expect(stored).not.toContain(a.key);
    expect(stored).not.toContain(a.owner);
  });

  it('answers only holders of the key, in the header', async () => {
    const server = setUp();
    const [room, other] = [await server.create(), await server.create()];
    const path = `/api/rooms/${room.id}/sync`;
    const body = { sv: 'AA==' };
    expect((await server.call('POST', path, body)).status).toBe(403);
    expect((await server.call('POST', `${path}?key=${room.key}`, body)).status).toBe(403);
    for (const key of [other.key, 'x'.repeat(43)]) {
      expect((await server.sync(room, {}, key)).status).toBe(404);
    }
    // Refused before the body is read.
    expect((await server.call('POST', path, 'not json', other.key)).status).toBe(404);
    expect((await server.sync(room)).status).toBe(200);
  });

  it('lets only the owner end a room', async () => {
    const server = setUp();
    const room = await server.create();
    const path = `/api/rooms/${room.id}`;
    expect((await server.call('DELETE', path)).status).toBe(403);
    expect((await server.call('DELETE', path, undefined, room.key)).status).toBe(403);
    expect((await server.call('DELETE', path, undefined, room.owner)).status).toBe(204);
    expect((await server.sync(room)).status).toBe(404);
  });

  it('keeps pushed changes, names their author and describes them itself', async () => {
    const server = setUp();
    const room = await server.create();
    const added = await push(server, room, (doc) =>
      tripDoc.insertStop(doc, createStop({ ...MOAB, id: 'moab' })),
    );
    expect(added.status).toBe(200);
    const after = await server.pull(room);
    expect(after.trip.stops.map(({ name }) => name)).toEqual(['Denver', 'Moab']);
    expect(after.activity.map(({ name, text }) => `${name} ${text}`)).toEqual([
      'Ana started editing together',
      'Ben added Moab',
    ]);
  });

  it('syncs the charging mark, apart from the fuel one, and says who changed it', async () => {
    const server = setUp();
    const room = await server.create();
    for (const charge of [true, false]) {
      const pushed = await push(server, room, (doc) =>
        tripDoc.setStopFields(doc, 'denver', { charge }),
      );
      expect(pushed.status).toBe(200);
      const { trip, activity } = await server.pull(room);
      expect(trip.stops[0].charge).toBe(charge);
      expect(trip.stops[0].refuel).toBeUndefined();
      expect(activity.at(-1)).toMatchObject({
        name: 'Ben',
        text: 'changed the charging stop setting of Denver',
      });
    }
  });

  it('answers 204 when there is nothing new', async () => {
    const server = setUp();
    const room = await server.create();
    const { revision, doc } = await server.pull(room);
    const sv = toBase64(Y.encodeStateVector(doc));
    expect((await server.sync(room, { sv, revision })).status).toBe(204);
    // A push of what the server already has changes nothing.
    expect((await server.sync(room, { sv, revision, update: encoded(doc) })).status).toBe(204);
    await push(server, room, (d) => tripDoc.setName(d, 'Utah'));
    expect((await server.sync(room, { sv, revision })).status).toBe(200);
  });

  it('cleans the name it shows to others', async () => {
    const server = setUp();
    const room = await server.create(docOf(trip()), `\u202e ${'n'.repeat(100)}\n`);
    expect((await server.pull(room)).activity[0].name).toBe('n'.repeat(40));
  });

  it.each<[string, (doc: Y.Doc) => void]>([
    ['a different trip id', (doc) => doc.getMap('meta').set('id', 'other-trip')],
    ['a name that is not text', (doc) => doc.getMap('meta').set('name', 5)],
    ['a stop that is not a map', (doc) => doc.getMap('stops').set('x', 'text')],
    [
      'a stop without a place',
      (doc) => doc.getMap<Y.Map<unknown>>('stops').get('denver')!.delete('location'),
    ],
    ['a setting out of range', (doc) => doc.getMap('settings').set('travelers', -1)],
    [
      'an item that renames itself',
      (doc) => {
        const links = doc.getMap<Y.Map<unknown>>('stops').get('denver')!.get('links');
        (links as Y.Map<unknown>).set('a', new Y.Map([['id', 'b']]));
      },
    ],
  ])('refuses %s and keeps what it had', async (_, change) => {
    const server = setUp();
    const room = await server.create();
    expect((await push(server, room, change)).status).toBe(422);
    const after = await server.pull(room);
    expect(after.trip.id).toBe('trip-1');
    expect(after.trip.stops).toHaveLength(1);
    expect(after.revision).toBe(1);
  });

  it('refuses what is not a trip, or not an update', async () => {
    const server = setUp();
    const create = (update: unknown) => server.call('POST', '/api/rooms', { update });
    expect((await create(encoded(new Y.Doc()))).status).toBe(422);
    expect((await create('%%%')).status).toBe(400);
    expect((await create(toBase64(new Uint8Array([9, 9, 9])))).status).toBe(400);
    const room = await server.create();
    // Claims a thousand million structs in a few bytes.
    const bomb = toBase64(new Uint8Array([1, 0x80, 0x94, 0xeb, 0xdc, 0x03, 1, 0]));
    expect((await server.sync(room, { update: bomb })).status).toBe(400);
    expect((await server.sync(room, { sv: '////' })).status).toBe(400);
  });

  it('takes a change sent again after its answer was lost', async () => {
    const server = setUp();
    const room = await server.create();
    const { doc, sv } = await server.pull(room);
    const send = () =>
      server.sync(room, { update: toBase64(Y.encodeStateAsUpdate(doc, fromBase64(sv))) });
    const write = (value: string) =>
      doc.getMap<Y.Map<unknown>>('stops').get('denver')!.set('new field', value);
    write('first');
    expect((await send()).status).toBe(200);
    // The answer never arrives, and meanwhile the stop is removed.
    await push(server, room, (theirs) => tripDoc.removeStop(theirs, 'denver'));
    // Yjs joins these to the value already sent, into one struct the server has half of.
    write('second');
    write('third');
    expect((await send()).status).toBe(200);
    expect((await server.pull(room)).trip.stops).toEqual([]);
  });

  it('refuses an update that builds on changes it does not have', async () => {
    const server = setUp();
    const room = await server.create();
    const { doc } = await server.pull(room);
    tripDoc.setName(doc, 'Unsent');
    const sent = Y.encodeStateVector(doc);
    tripDoc.setName(doc, 'Sent');
    const update = toBase64(Y.encodeStateAsUpdate(doc, sent));
    expect((await server.sync(room, { update })).status).toBe(409);
    expect((await server.pull(room)).revision).toBe(1);
  });

  it('limits the size of a message, a document and everything stored', async () => {
    const large = docOf(
      createTrip({ now: NOW, stops: [createStop({ ...MOAB, note: 'n'.repeat(3000) })] }),
    );
    const update = encoded(large);
    const create = (server: ReturnType<typeof setUp>) =>
      server.call('POST', '/api/rooms', { update });
    expect((await create(setUp({ MAX_ROOM_BYTES: '2000' }))).status).toBe(413);
    expect((await create(setUp({ MAX_STORAGE_BYTES: '2000' }))).status).toBe(507);

    const server = setUp({ MAX_ROOM_BYTES: '2000' });
    const room = await server.create();
    const grow = await push(server, room, (doc) =>
      tripDoc.setStopFields(doc, 'denver', { note: 'n'.repeat(3000) }),
    );
    expect(grow.status).toBe(413);
    const huge = await server.sync(room, { update: 'A'.repeat(20_000) });
    expect(huge.status).toBe(413);
  });

  it('limits how often one client may ask', async () => {
    const server = setUp({ RATE_LIMIT_SYNC: '2' });
    const room = await server.create();
    await server.sync(room);
    await server.sync(room);
    expect((await server.sync(room)).status).toBe(429);
  });

  it('counts rooms toward the storage total after a restart', () => {
    const store = new Store(':memory:', 100);
    store.createRoom(new Uint8Array(90), '[]', NOW);
    expect(() => store.createRoom(new Uint8Array(20), '[]', NOW)).toThrow('no room');
  });
});

/** An update of items written by hand, in ways an editor never would. */
type Crafted = {
  client: number;
  clock?: number;
  /** `gc` is the length of a struct that stands for collected values. */
  items: readonly {
    origin?: [number, number];
    /** The id of the map written to, instead of a root's name. */
    parent?: [number, number];
    map?: string;
    key?: string;
    gc?: number;
    /** How many values the item holds: its length. */
    values?: number;
    /** The length of an item whose values are deleted. */
    deleted?: number;
  }[];
};

function craft(sections: readonly Crafted[]): string {
  const out: number[] = [];
  const uint = (value: number) => {
    for (; value > 0x7f; value = Math.floor(value / 128)) out.push(0x80 | (value % 128));
    out.push(value);
  };
  const text = (value: string) => {
    uint(value.length);
    out.push(...Buffer.from(value));
  };
  uint(sections.length);
  for (const { client, clock = 0, items } of sections) {
    uint(items.length);
    uint(client);
    uint(clock);
    for (const item of items) {
      const { origin, parent, map = 'meta', key = 'name', gc, values = 1, deleted } = item;
      if (gc !== undefined) {
        out.push(0);
        uint(gc);
        continue;
      }
      // ContentAny, with the bit for an origin or for a key in a map.
      // The content's kind (1 deleted, 8 values), with the bit for an origin or for a key.
      out.push((deleted ? 1 : 8) | (origin ? 0x80 : 0x20));
      if (origin) origin.forEach(uint);
      else {
        if (parent) {
          uint(0);
          parent.forEach(uint);
        } else {
          uint(1);
          text(map);
        }
        text(key);
      }
      if (deleted) {
        uint(deleted);
        continue;
      }
      // Each value is the string "x".
      uint(values);
      for (let i = 0; i < values; i++) {
        out.push(119);
        text('x');
      }
    }
  }
  uint(0);
  return toBase64(new Uint8Array(out));
}

const many = <T>(count: number, make: (index: number) => T) =>
  Array.from({ length: count }, (_, i) => make(i));

describe('updates made to be slow to merge', () => {
  /** Sends the batches to a room in turn; the last must be refused, and everything fast. */
  async function refused(...batches: string[]) {
    const server = setUp();
    const room = await server.create();
    const statuses: number[] = [];
    for (const update of batches) {
      const started = performance.now();
      statuses.push((await server.sync(room, { update })).status);
      expect(performance.now() - started).toBeLessThan(2000);
    }
    expect(statuses.at(-1)).toBe(422);
    return statuses;
  }

  it('many clients at one position, low ids first and then higher ones', async () => {
    const clients = (first: number) =>
      many(4000, (i) => ({ client: first + i, items: [{ key: 'k' }] }));
    await refused(craft(clients(1000)), craft(clients(100_000)));
  });

  it('a long chain from low ids, then many values over its start from a high one', async () => {
    // Two clients take turns, so that Yjs cannot join the chain into one struct.
    const links = 2000;
    const chain = [5, 6].map((client) => ({
      client,
      items: many(links, (i) => {
        if (client === 6) return { origin: [5, i] as [number, number] };
        return i ? { origin: [6, i - 1] as [number, number] } : { key: 'k' };
      }),
    }));
    const forks = many(2000, () => ({ origin: [5, 0] as [number, number] }));
    const statuses = await refused(craft(chain), craft([{ client: 2 ** 31, items: forks }]));
    expect(statuses[0]).toBe(200);
  });

  it('one client writing the first value of a key over and over', async () => {
    await refused(craft([{ client: 7, items: many(20_000, () => ({ key: 'k' })) }]));
  });

  it('more clients, or more values, than a trip has', async () => {
    const lone = many(10_001, (i) => ({ client: 1000 + i, items: [{ key: `k${i}` }] }));
    await refused(craft(lone));
    await refused(craft([{ client: 7, items: many(100_001, () => ({ gc: 1 })) }]));
  });

  it('other root types, and lists', async () => {
    await refused(craft([{ client: 7, items: [{ map: 'junk' }] }]));
    const extra = (make: (doc: Y.Doc) => void) => {
      const doc = docOf(trip());
      make(doc);
      return encoded(doc);
    };
    await refused(extra((doc) => doc.getArray('junk').insert(0, [1])));
    await refused(extra((doc) => doc.getMap('meta').set('list', new Y.Array())));
    const list = new Y.Doc();
    list.getArray('stops').insert(0, ['b']);
    list.getArray('stops').insert(0, ['a']);
    await refused(encoded(list));
  });

  it('a repeated client section, or deletions that overlap', async () => {
    const section = { client: 7, items: [{ key: 'k' }] };
    await refused(craft([section, { client: 8, items: [{ key: 'k' }] }, section]));
    // No structs; client 9 deletes clocks 0 to 4 twice.
    await refused(toBase64(new Uint8Array([0, 1, 9, 2, 0, 5, 0, 5])));
  });

  it('many clients waiting on the last of many values, each of which waits in turn', async () => {
    const [waiters, links] = [5000, 4998];
    const firsts = many(links, (i) => ({ client: 100_000 + i, items: [{ key: `w${i}` }] }));
    const chain = {
      client: 1,
      items: many(links, (i) => ({ parent: [100_000 + i, 0] as [number, number], key: `y${i}` })),
    };
    const waiting = many(waiters, (i) => ({
      client: 10 + i,
      items: [{ parent: [1, links - 1] as [number, number], key: `x${i}` }],
    }));
    // In the order that has all of them waiting before the chain gets anywhere.
    const update = fromBase64(craft([...firsts.reverse(), ...waiting, chain]));
    const started = performance.now();
    inspectUpdates([update]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    ['items', { key: 'k', values: 0 }],
    ['items under another root', { map: 'junk', values: 0 }],
    ['collected values', { gc: 0 }],
  ])('%s of no length', async (_, item) => {
    const update = craft([{ client: 7, items: many(40_000, () => item) }]);
    await refused(update);
    const server = setUp();
    const started = performance.now();
    expect((await server.call('POST', '/api/rooms', { update })).status).toBe(422);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('what the room already has, sent again, is not applied again', async () => {
    const server = setUp();
    const room = await server.create();
    // One run of 100,000 deleted values, which Yjs cuts wherever something builds on it.
    const run = craft([{ client: 5, items: [{ key: 'k', deleted: 100_000 }] }]);
    expect((await server.sync(room, { update: run })).status).toBe(200);
    const { revision } = await server.pull(room);
    // The same clocks again, each written over another part of that run.
    const again = craft([
      // From the end, so that every cut shifts all the earlier ones.
      { client: 5, items: many(100_000, (i) => ({ origin: [5, 99_999 - i] as [number, number] })) },
    ]);
    const started = performance.now();
    expect((await server.sync(room, { update: again })).status).toBeLessThan(300);
    expect(performance.now() - started).toBeLessThan(1000);
    expect((await server.pull(room)).revision).toBe(revision);
    // A new room has nothing to leave out, so there a repeat is refused.
    const twice = craft([
      { client: 5, items: [{ key: 'k' }] },
      { client: 6, items: [{ key: 'k' }] },
      { client: 5, items: [{ key: 'k' }] },
    ]);
    expect((await server.call('POST', '/api/rooms', { update: twice })).status).toBe(422);
  });

  it('also when a new room is made', async () => {
    const server = setUp();
    const update = craft([{ client: 7, items: many(20_000, () => ({ key: 'k' })) }]);
    expect((await server.call('POST', '/api/rooms', { update })).status).toBe(422);
  });

  it('accepts a trip that many sessions edited, some at the same time', async () => {
    const server = setUp();
    const main = docOf(trip());
    for (let session = 0; session < 1500; session++) {
      // A new page load is a new client; every tenth one edits without seeing the one before.
      const page = new Y.Doc();
      Y.applyUpdate(page, Y.encodeStateAsUpdate(main));
      const other = session % 10 ? null : new Y.Doc();
      if (other) Y.applyUpdate(other, Y.encodeStateAsUpdate(main));
      for (const doc of other ? [page, other] : [page]) {
        tripDoc.editTrip(doc, new Date(Date.parse(NOW) + session).toISOString(), (d) =>
          tripDoc.setStopFields(d, 'denver', { note: `${session} ${doc.clientID}` }),
        );
        Y.applyUpdate(main, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(main)));
        doc.destroy();
      }
    }
    const room = await server.create(main);
    const added = await push(server, room, (doc) =>
      tripDoc.insertStop(doc, createStop({ ...MOAB, id: 'moab' })),
    );
    expect(added.status).toBe(200);
  }, 60_000);

  it('does not freeze a co-editor whose server sends one', async () => {
    const doc = docOf(trip());
    const answer: SyncResponse = {
      revision: 2,
      sv: toBase64(Y.encodeStateVector(doc)),
      update: craft([{ client: 7, items: many(20_000, () => ({ key: 'k' })) }]),
      activity: [],
    };
    const seen: SyncStatus[] = [];
    const session = new SyncSession({
      doc,
      tripId: 'trip-1',
      name: () => '',
      send: async () => Response.json(answer),
      status: (status) => seen.push(status),
      activity: () => undefined,
    });
    const started = performance.now();
    session.start();
    await vi.waitFor(() => expect(seen).toContain('rejected'));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('the merge guard', () => {
  const slow = () => [
    fromBase64(craft([{ client: 7, items: many(30_000, () => ({ key: 'k' })) }])),
  ];
  const good = () => [Y.encodeStateAsUpdate(docOf(trip()))];
  const check = (guard: MergeGuard, updates: Uint8Array[], client = 'a') =>
    guard.turn(client, (trial) => trial(updates));
  /** A worker that is ready, and then does `onMessage`. */
  const worker = (onMessage: string) =>
    new URL(
      `data:text/javascript,${encodeURIComponent(
        `import { parentPort } from 'node:worker_threads';
        parentPort.on('message', () => { ${onMessage} });
        parentPort.postMessage('ready');`,
      )}`,
    );

  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it('stops a merge that takes too long, without blocking meanwhile, and carries on', async () => {
    const guard = new MergeGuard(500);
    await guard.start();
    let ticks = 0;
    const clock = setInterval(() => ticks++, 20);
    const started = performance.now();
    await expect(check(guard, slow())).rejects.toMatchObject({ status: 422 });
    clearInterval(clock);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(ticks).toBeGreaterThan(10);
    await expect(check(guard, good())).resolves.toBeUndefined();
  });

  it.each([
    ['is missing', new URL('./no-such-worker.mjs', import.meta.url)],
    ['fails on loading', new URL('data:text/javascript,throw new Error("broken")')],
    ['dies at work', worker('process.exit(1)')],
  ])('blames the server, not the update, when the worker %s', async (_, script) => {
    const guard = new MergeGuard(undefined, script);
    await expect(guard.start()).rejects.toMatchObject({ status: 503 });
    await expect(check(guard, good())).rejects.toMatchObject({ status: 503 });
  });

  it('blames an update that runs the worker out of memory', async () => {
    const guard = new MergeGuard(
      60_000,
      worker('const kept = []; for (;;) kept.push(new Array(100_000).fill(kept.length));'),
    );
    await expect(check(guard, good())).rejects.toMatchObject({ status: 422 });
  }, 90_000);

  it('turns callers away rather than queue without end', async () => {
    const guard = new MergeGuard();
    const checks = await Promise.allSettled(many(25, (i) => check(guard, good(), `${i}`)));
    expect(checks.filter(({ status }) => status === 'rejected')).toHaveLength(5);
  });

  it('leaves room for others when one client asks a great deal', async () => {
    const guard = new MergeGuard();
    const greedy = many(20, () => check(guard, good(), 'greedy'));
    const other = check(guard, good(), 'other');
    const checks = await Promise.allSettled(greedy);
    const refused = checks.filter((result) => result.status === 'rejected');
    expect(refused).toHaveLength(12);
    expect(refused[0]).toMatchObject({ reason: { status: 429 } });
    await expect(other).resolves.toBeUndefined();
    // Its places are free again.
    await expect(check(guard, good(), 'greedy')).resolves.toBeUndefined();
  });

  it('keeps every change when five editors push at once', async () => {
    const server = setUp();
    const room = await server.create();
    const { doc, sv } = await server.pull(room);
    const updates = many(5, (i) => {
      const editor = new Y.Doc();
      Y.applyUpdate(editor, Y.encodeStateAsUpdate(doc));
      tripDoc.insertStop(editor, createStop({ ...MOAB, id: `stop-${i}` }));
      return toBase64(Y.encodeStateAsUpdate(editor, fromBase64(sv)));
    });
    const answers = await Promise.all(updates.map((update) => server.sync(room, { update })));
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    expect((await server.pull(room)).trip.stops).toHaveLength(6);
  });

  it.each([
    ['the connection', {}, '203.0.113.7'],
    ['what a trusted proxy says', { TRUST_PROXY: '1' }, '198.51.100.2'],
  ])('counts a client by %s', async (_, env, expected) => {
    const clients: string[] = [];
    const guard = {
      turn: (client: string, work: (trial: () => Promise<void>) => unknown) => {
        clients.push(client);
        return work(async () => undefined);
      },
    } as unknown as MergeGuard;
    const server = setUp(env, guard);
    const headers = {
      'Content-Type': 'application/json',
      'X-Forwarded-For': '192.0.2.1, 198.51.100.2',
    };
    const post = (path: string, body: object, key = '') =>
      server.app.request(path, {
        method: 'POST',
        headers: { ...headers, ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify(body),
      });
    const update = encoded(docOf(trip()));
    const room = (await (await post('/api/rooms', { update })).json()) as Room;
    await post(`/api/rooms/${room.id}/sync`, { sv: 'AA==', update }, room.key);
    expect(clients).toEqual([expected, expected]);
  });

  it.each<[string, Parameters<typeof craft>[0]]>([
    ['a value of an unknown client', [{ client: 7, items: [{ origin: [8, 0] }] }]],
    ['a value after a gap', [{ client: 7, clock: 5, items: [{ key: 'k' }] }]],
    [
      'values that wait for each other',
      [
        { client: 7, items: [{ origin: [8, 0] }] },
        { client: 8, items: [{ origin: [7, 0] }] },
      ],
    ],
    [
      'many values waiting on one that is not there',
      [{ client: 7, items: many(30_000, (i) => ({ origin: [8, i] as [number, number] })) }],
    ],
  ])('is not asked to try %s', async (_, sections) => {
    let trials = 0;
    const guard = {
      turn: (_: string, work: (trial: () => Promise<void>) => unknown) =>
        work(async () => void trials++),
    } as unknown as MergeGuard;
    const server = setUp({}, guard);
    const room = await server.create();
    expect(trials).toBe(1);
    const update = craft(sections);
    const response = await server.sync(room, { update });
    expect(response.status).toBe(409);
    expect((await server.call('POST', '/api/rooms', { update })).status).toBe(409);
    expect(trials).toBe(1);
  });

  it('is not asked to try the deletion of values that are not there', async () => {
    const server = setUp();
    const room = await server.create();
    // No structs; client 9 deletes clocks 0 to 4.
    const update = toBase64(new Uint8Array([0, 1, 9, 1, 0, 5]));
    expect((await server.sync(room, { update })).status).toBe(409);
  });
});

describe('two editors', () => {
  async function editors() {
    const server = setUp({}, NO_GUARD);
    const first = docOf(trip());
    const room = await server.create(first);
    const join = (doc: Y.Doc, name: string) => {
      const state = { status: '' as SyncStatus, activity: [] as readonly Activity[] };
      const session = new SyncSession({
        doc,
        tripId: 'trip-1',
        name: () => name,
        send: async (body) => server.sync(room, body),
        status: (status) => (state.status = status),
        activity: (activity) => (state.activity = activity),
      });
      session.start();
      return { doc, session, state, trip: () => tripDoc.readTrip(doc)! };
    };
    const second = new Y.Doc();
    Y.applyUpdate(second, fromBase64((await server.pull(room)).update));
    const [ana, ben] = [join(first, 'Ana'), join(second, 'Ben')];
    return { server, room, ana, ben };
  }

  const names = (value: Trip) => value.stops.map(({ name }) => name);
  const edit = (doc: Y.Doc, change: (doc: Y.Doc) => boolean) => tripDoc.editTrip(doc, NOW, change);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('see each other\u2019s changes within seconds, concurrent ones included', async () => {
    const { ana, ben } = await editors();
    await vi.advanceTimersByTimeAsync(1000);
    edit(ana.doc, (d) => tripDoc.insertStop(d, createStop({ ...MOAB, id: 'moab' })));
    edit(ben.doc, (d) => tripDoc.insertStop(d, createStop({ ...VEGAS, id: 'vegas' })));
    await vi.advanceTimersByTimeAsync(5000);
    expect(names(ana.trip())).toHaveLength(3);
    expect(ana.trip()).toEqual(ben.trip());
    expect(ana.state.status).toBe('synced');
    expect(ben.state.activity.map(({ name, text }) => `${name} ${text}`)).toEqual(
      expect.arrayContaining(['Ana added Moab', 'Ben added Vegas']),
    );
    edit(ben.doc, (d) => tripDoc.removeStop(d, 'denver'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(names(ana.trip())).not.toContain('Denver');
    ana.session.stop();
    ben.session.stop();
  });

  it('are told when the room has ended, and keep their copies', async () => {
    const { server, room, ana, ben } = await editors();
    await vi.advanceTimersByTimeAsync(1000);
    await server.call('DELETE', `/api/rooms/${room.id}`, undefined, room.owner);
    await vi.advanceTimersByTimeAsync(5000);
    expect([ana.state.status, ben.state.status]).toEqual(['gone', 'gone']);
    expect(names(ben.trip())).toEqual(['Denver']);
  });
});

describe('a client', () => {
  const answerWith = (change: (doc: Y.Doc) => void) => {
    const doc = docOf(trip());
    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
    change(theirs);
    const answer: SyncResponse = {
      revision: 2,
      sv: toBase64(Y.encodeStateVector(theirs)),
      update: encoded(theirs),
      activity: [],
    };
    return { doc, response: () => Response.json(answer) };
  };

  it('does not apply what would not be a valid copy of its trip', async () => {
    const { doc, response } = answerWith((d) => d.getMap('meta').set('id', 'another-trip'));
    const seen: SyncStatus[] = [];
    const session = new SyncSession({
      doc,
      tripId: 'trip-1',
      name: () => '',
      send: async () => response(),
      status: (status) => seen.push(status),
      activity: () => undefined,
    });
    session.start();
    await vi.waitFor(() => expect(seen).toContain('rejected'));
    expect(tripDoc.readTrip(doc)!.id).toBe('trip-1');
  });

  it('keeps edits made while the server cannot be reached', async () => {
    vi.useFakeTimers();
    const server = setUp({}, NO_GUARD);
    const doc = docOf(trip());
    const room = await server.create(doc);
    let down = true;
    let status: SyncStatus | undefined;
    const session = new SyncSession({
      doc,
      tripId: 'trip-1',
      name: () => 'Ana',
      send: async (body) => {
        if (down) throw new TypeError('offline');
        return server.sync(room, body);
      },
      status: (next) => (status = next),
      activity: () => undefined,
    });
    session.start();
    tripDoc.setName(doc, 'Written offline');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(status).toBe('offline');
    down = false;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(status).toBe('synced');
    expect((await server.pull(room)).trip.name).toBe('Written offline');
    session.stop();
    vi.useRealTimers();
  });
});

describe('describing a change', () => {
  const stops = ['A', 'B', 'C', 'D'].map((name) => createStop({ ...MOAB, id: name, name }));
  const base = createTrip({ now: NOW, stops });
  const changed = (patch: Partial<Trip>) => describeChanges(base, { ...base, ...patch });
  const [a, b, c, d] = stops;

  it('names the stop that was moved', () => {
    expect(changed({ stops: [b, c, d, a] })).toEqual(['moved A']);
    expect(changed({ stops: [d, a, b, c] })).toEqual(['moved D']);
    expect(changed({ stops: [b, a, d, c] })).toEqual(['reordered the stops']);
  });

  it('notices a stop marked for filling up', () => {
    expect(changed({ stops: [{ ...a, refuel: true }, b, c, d] })).toEqual([
      'changed the fuel stop setting of A',
    ]);
  });

  it('notices a stop marked for charging', () => {
    expect(changed({ stops: [{ ...a, charge: true }, b, c, d] })).toEqual([
      'changed the charging stop setting of A',
    ]);
  });

  it('says what was edited, and sums up a long list', () => {
    expect(changed({ name: 'West', stops: [{ ...a, note: 'x', name: 'Z' }, b, c] })).toEqual([
      'renamed the trip to West',
      'renamed A to Z',
      'changed the note of Z',
      'removed D',
    ]);
    const many = Array.from({ length: 20 }, (_, i) => createStop({ ...MOAB, name: `S${i}` }));
    const texts = changed({ stops: [...stops, ...many] });
    expect(texts).toHaveLength(8);
    expect(texts.at(-1)).toBe('made 13 more changes');
  });
});
