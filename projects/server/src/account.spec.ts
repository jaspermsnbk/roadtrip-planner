import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createStop,
  createTrip,
  encodeShareTrip,
  parseBackupFile,
  type Trip,
} from '@roadtrip/core';
import * as Y from 'yjs';
import * as tripDoc from '../../roadtrip-planner/src/app/features/trips/trip-doc';
import { createApp } from './app';
import { readConfig } from './config';
import { publicId } from './identity';
import type { MergeGuard } from './merge-guard';
import { Store } from './store';
import { Upstream } from './upstream';

const NOW = '2026-12-26T12:00:00.000Z';
const DENVER = { name: 'Denver', location: { lng: -104.99, lat: 39.739 } };
const ORIGIN = 'http://trips.test';

const trip = (id = 'trip-1', name = 'Rockies'): Trip =>
  createTrip({ now: NOW, id, name, stops: [createStop({ ...DENVER, id: 'denver' })] });

const size = (value: Trip) => Buffer.byteLength(JSON.stringify(value));

type Who = 'ada' | 'ben' | null;

function setUp(env: Record<string, string> = {}, path = ':memory:') {
  const config = readConfig({ AUTH_HEADER_SUB: 'Remote-Sub', ...env });
  const store = new Store(path, config.maxStorageBytes, config.maxUserStorageBytes);
  const app = createApp({
    config,
    store,
    upstream: new Upstream('test'),
    guard: {
      turn: (_: string, work: (trial: () => Promise<void>) => unknown) =>
        work(async () => undefined),
    } as unknown as MergeGuard,
    remoteAddress: () => '203.0.113.7',
    now: () => new Date(NOW),
  });
  const call = (
    who: Who,
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(url, {
      method,
      headers: {
        Host: 'trips.test',
        ...(who ? { 'Remote-Sub': who } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const save = (who: Who, value: Trip, revision?: string | null) =>
    call(who, 'PUT', `/api/account/trips/${value.id}`, { trip: value, revision });
  const revisionOf = async (response: Response) =>
    ((await response.json()) as { revision: string }).revision;
  const list = async (who: Who) =>
    ((await (await call(who, 'GET', '/api/account/trips')).json()) as { trips: unknown[] }).trips;
  return { store, call, save, revisionOf, list };
}

const code = async (response: Response) =>
  [response.status, ((await response.json()) as { error: { code: string } }).error.code] as const;

describe('account data', () => {
  const OTHER = { Origin: 'http://evil.test' };

  it('says how much storage the trips take', async () => {
    const { call, save } = setUp({ MAX_USER_STORAGE_BYTES: '5000' });
    await save('ada', trip());
    await save('ben', trip('trip-2'));
    const body = await (await call('ada', 'GET', '/api/account/trips')).json();
    expect(body).toMatchObject({ usedBytes: size(trip()), maxBytes: 5000 });
  });

  it('gives all of a user’s trips as a file that can be imported', async () => {
    const { call, save } = setUp();
    await save('ada', trip());
    await save('ada', trip('trip-2', 'Utah'));
    await save('ben', trip('trip-3', 'Coast'));
    const response = await call('ada', 'GET', '/api/account/export');
    expect(response.status).toBe(200);
    expect(parseBackupFile(await response.text())).toEqual([trip(), trip('trip-2', 'Utah')]);

    expect(await code(await call(null, 'GET', '/api/account/export'))).toEqual([401, 'signed-out']);
    expect(await code(await call('ada', 'GET', '/api/account/export', undefined, OTHER))).toEqual([
      403,
      'origin-not-allowed',
    ]);
  });

  it('deletes all of one user’s data and nothing of another’s', async () => {
    const { store, call, save, list } = setUp({ MAX_USER_STORAGE_BYTES: String(size(trip())) });
    await save('ada', trip());
    await save('ben', trip());
    const data = await encodeShareTrip(trip());
    const post = async (who: Who, url: string, body: unknown) =>
      (await (await call(who, 'POST', url, body)).json()) as { id: string; token: string };
    const share = await post('ada', '/api/shares', { data });
    const theirs = await post('ben', '/api/shares', { data });
    const api = await post('ada', '/api/v1/trips', { stops: [DENVER] });
    const doc = new Y.Doc();
    tripDoc.writeTrip(doc, trip());
    const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
    const room = (await (
      await call('ada', 'POST', '/api/rooms', { name: 'Ada', update })
    ).json()) as { id: string; key: string; owner: string };

    expect((await call('ada', 'DELETE', '/api/account')).status).toBe(204);
    expect(await list('ada')).toEqual([]);
    expect(await list('ben')).toHaveLength(1);
    const owners = (table: string) =>
      (store as unknown as { db: DatabaseSync }).db
        .prepare(`SELECT user_id FROM ${table} ORDER BY user_id`)
        .all()
        .map((row) => row['user_id']);
    expect(owners('items')).toEqual([null, null, 'ben']);
    expect(owners('rooms')).toEqual([null]);
    // Both keep working for whoever has the token or key.
    expect((await call(null, 'GET', `/api/shares/${share.id}`)).status).toBe(200);
    expect((await call(null, 'GET', `/api/shares/${theirs.id}`)).status).toBe(200);
    expect((await call(null, 'GET', `/api/v1/trips/${api.id}`)).status).toBe(200);
    expect(store.checkRoomKey(room.id, room.key)).toBe(1);
    // The space is free again.
    expect((await save('ada', trip())).status).toBe(201);
    // Again, with nothing there, is no error.
    await call('ada', 'DELETE', '/api/account');
    expect((await call('ada', 'DELETE', '/api/account')).status).toBe(204);
  });

  it('refuses to delete for another origin, nobody or someone else', async () => {
    const { call, save, list } = setUp();
    await save('ada', trip());
    const remove = async (who: Who, headers: Record<string, string> = {}) =>
      code(await call(who, 'DELETE', '/api/account', undefined, headers));
    expect(await remove('ada', OTHER)).toEqual([403, 'origin-not-allowed']);
    expect(await remove(null)).toEqual([401, 'signed-out']);
    expect(await remove('ada', { 'X-Roadtrip-User': publicId('ben') })).toEqual([
      409,
      'user-changed',
    ]);
    expect(await list('ada')).toHaveLength(1);
  });

  it('limits how often', async () => {
    const { call } = setUp({ RATE_LIMIT_WRITE: '2' });
    await call('ada', 'DELETE', '/api/account');
    await call('ada', 'DELETE', '/api/account');
    expect((await call('ada', 'DELETE', '/api/account')).status).toBe(429);
  });
});

describe('account trips', () => {
  it('saves, lists, returns, updates and deletes a trip', async () => {
    const { call, save, revisionOf, list } = setUp();
    const created = await save('ada', trip());
    expect(created.status).toBe(201);
    const first = await revisionOf(created);

    expect(await list('ada')).toEqual([
      {
        id: 'trip-1',
        name: 'Rockies',
        createdAt: NOW,
        updatedAt: NOW,
        stopCount: 1,
        revision: first,
      },
    ]);
    const got = await call('ada', 'GET', '/api/account/trips/trip-1');
    expect(await got.json()).toEqual({ trip: trip(), revision: first });

    const updated = await save('ada', trip('trip-1', 'Utah'), first);
    expect(updated.status).toBe(200);
    expect(await revisionOf(updated)).not.toBe(first);

    expect((await call('ada', 'DELETE', '/api/account/trips/trip-1')).status).toBe(204);
    expect((await call('ada', 'DELETE', '/api/account/trips/trip-1')).status).toBe(404);
    expect(await list('ada')).toEqual([]);
  });

  it('answers 401 without a user, and while identity is off', async () => {
    for (const [env, who] of [
      [{}, null],
      [{ AUTH_HEADER_SUB: '' }, 'ada'],
    ] as const) {
      const { call, save } = setUp(env);
      for (const response of [
        await call(who, 'GET', '/api/account/trips'),
        await call(who, 'GET', '/api/account/trips/trip-1'),
        await save(who, trip()),
        await call(who, 'DELETE', '/api/account/trips/trip-1'),
      ]) {
        expect(await code(response)).toEqual([401, 'signed-out']);
      }
    }
  });

  it("never touches another user's trip", async () => {
    const { call, save, revisionOf, list } = setUp();
    const revision = await revisionOf(await save('ada', trip()));

    expect(await list('ben')).toEqual([]);
    expect((await call('ben', 'GET', '/api/account/trips/trip-1')).status).toBe(404);
    expect((await call('ben', 'DELETE', '/api/account/trips/trip-1')).status).toBe(404);
    expect((await save('ben', trip('trip-1', 'Mine'), revision)).status).toBe(404);
    // The same id in Ben's account is a trip of his own.
    expect((await save('ben', trip('trip-1', 'Mine'))).status).toBe(201);
    expect((await call('ben', 'DELETE', '/api/account/trips/trip-1')).status).toBe(204);
    const got = await call('ada', 'GET', '/api/account/trips/trip-1');
    expect(await got.json()).toEqual({ trip: trip(), revision });
  });

  it('refuses a stale revision and writes nothing', async () => {
    const { call, save, revisionOf } = setUp();
    const first = await revisionOf(await save('ada', trip()));
    const second = await revisionOf(await save('ada', trip('trip-1', 'Phone'), first));

    for (const revision of [first, null, undefined]) {
      expect(await code(await save('ada', trip('trip-1', 'Laptop'), revision))).toEqual([
        409,
        'stale-revision',
      ]);
    }
    const stale = await call('ada', 'DELETE', `/api/account/trips/trip-1?revision=${first}`);
    expect(stale.status).toBe(409);
    const got = await call('ada', 'GET', '/api/account/trips/trip-1');
    expect(await got.json()).toEqual({ trip: trip('trip-1', 'Phone'), revision: second });

    // A save whose answer was lost is sent again.
    const again = await save('ada', trip('trip-1', 'Phone'), first);
    expect(again.status).toBe(200);
    expect(await revisionOf(again)).toBe(second);
    const current = await call('ada', 'DELETE', `/api/account/trips/trip-1?revision=${second}`);
    expect(current.status).toBe(204);
  });

  it('never repeats a revision after a trip is deleted and saved again', async () => {
    const { call, save, revisionOf } = setUp();
    const old = await revisionOf(await save('ada', trip()));
    await call('ada', 'DELETE', '/api/account/trips/trip-1');
    expect((await save('ada', trip(), old)).status).toBe(404);
    await save('ada', trip('trip-1', 'Again'));
    expect((await save('ada', trip('trip-1', 'Old device'), old)).status).toBe(409);
  });

  it('refuses what is not a trip, or not the one in the address', async () => {
    const { call } = setUp();
    const put = (body: unknown, id = 'trip-1') =>
      call('ada', 'PUT', `/api/account/trips/${id}`, body);
    expect(await code(await put({ trip: { ...trip(), stops: 'none' } }))).toEqual([
      400,
      'invalid-trip',
    ]);
    expect(await code(await put(null))).toEqual([400, 'invalid-trip']);
    expect(await code(await put({ trip: trip() }, 'other'))).toEqual([400, 'invalid-request']);
    expect(await code(await put({ trip: trip(), revision: 1 }))).toEqual([400, 'invalid-request']);
  });

  it('holds each user to a quota within the server limit', async () => {
    const bytes = size(trip('trip-1'));
    const { call, save, revisionOf } = setUp({
      MAX_USER_STORAGE_BYTES: String(bytes + 5),
      MAX_STORAGE_BYTES: String(2 * bytes + 10),
    });
    const revision = await revisionOf(await save('ada', trip('trip-1')));
    expect(await code(await save('ada', trip('trip-2')))).toEqual([507, 'account-full']);
    expect(await code(await save('ada', trip('trip-1', 'x'.repeat(100)), revision))).toEqual([
      507,
      'account-full',
    ]);
    // Ben has room of his own, but only what the server has left.
    expect((await save('ben', trip('trip-1'))).status).toBe(201);
    expect(await code(await save('cy' as Who, trip('trip-1')))).toEqual([507, 'storage-full']);
    await call('ada', 'DELETE', '/api/account/trips/trip-1');
    expect((await save('ada', trip('trip-2'))).status).toBe(201);
  });

  it('rate limits writes', async () => {
    const { call, save } = setUp({ RATE_LIMIT_WRITE: '1' });
    expect((await save('ada', trip())).status).toBe(201);
    expect((await save('ada', trip())).status).toBe(429);
    expect((await call('ada', 'DELETE', '/api/account/trips/trip-1')).status).toBe(429);
    // Sharing has its own allowance.
    const data = await encodeShareTrip(trip());
    expect((await call('ada', 'POST', '/api/shares', { data })).status).toBe(201);
  });

  it('refuses web pages of other origins', async () => {
    const { call, save, list } = setUp({ CORS_ORIGINS: 'http://app.test,*' });
    await save('ada', trip());
    const from = (origin: string, method: string, url: string, body?: unknown) =>
      call('ada', method, url, body, { Origin: origin });
    const data = await encodeShareTrip(trip());
    for (const origin of ['http://evil.test', 'http://trips.test.evil.test', 'null']) {
      for (const response of [
        await from(origin, 'PUT', '/api/account/trips/trip-2', { trip: trip('trip-2') }),
        await from(origin, 'DELETE', '/api/account/trips/trip-1'),
        await from(origin, 'GET', '/api/account/trips'),
        await from(origin, 'POST', '/api/shares', { data }),
        await from(origin, 'POST', '/api/v1/trips', { stops: [] }),
        await from(origin, 'POST', '/api/rooms', {}),
      ]) {
        expect(await code(response)).toEqual([403, 'origin-not-allowed']);
      }
    }
    expect(await list('ada')).toHaveLength(1);
    expect((await from(ORIGIN, 'GET', '/api/account/trips')).status).toBe(200);
    expect((await from('http://app.test', 'DELETE', '/api/account/trips/trip-1')).status).toBe(204);
    // Signed out, there is no one to act as: as before.
    const anonymous = await call(
      null,
      'POST',
      '/api/shares',
      { data },
      { Origin: 'http://x.test' },
    );
    expect(anonymous.status).toBe(201);
  });
});

describe('owners and existing databases', () => {
  let directory: string;
  let path: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'roadtrip-account-'));
    path = join(directory, 'db.sqlite');
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const owners = (table: string) => {
    const db = new DatabaseSync(path);
    const rows = db.prepare(`SELECT user_id FROM ${table} ORDER BY rowid`).all();
    db.close();
    return rows.map((row) => row['user_id']);
  };

  it('records who made a share, an API trip and a room', async () => {
    const { store, call } = setUp({}, path);
    const doc = new Y.Doc();
    tripDoc.writeTrip(doc, trip());
    const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
    const data = await encodeShareTrip(trip());
    for (const who of ['ada', null] as const) {
      expect((await call(who, 'POST', '/api/shares', { data })).status).toBe(201);
      expect((await call(who, 'POST', '/api/v1/trips', { stops: [] })).status).toBe(201);
      expect((await call(who, 'POST', '/api/rooms', { update })).status).toBe(201);
    }
    store.close();
    expect(owners('items')).toEqual(['ada', 'ada', null, null]);
    expect(owners('rooms')).toEqual(['ada', null]);
  });

  it('adds the owner column without losing rows', async () => {
    const data = await encodeShareTrip(trip());
    const before = setUp({}, path);
    const share = before.store.create('share', data, NOW);
    const room = before.store.createRoom(new Uint8Array([0, 0]), '[]', NOW);
    before.store.close();
    // Back to the schema from before account trips.
    const db = new DatabaseSync(path);
    db.exec(`ALTER TABLE items DROP COLUMN user_id;
      ALTER TABLE rooms DROP COLUMN user_id;
      DROP TABLE account_trips;`);
    db.close();

    const { store, call } = setUp({}, path);
    expect(store.get('share', share.id)).toBe(data);
    expect(store.checkRoomKey(room.id, room.key)).toBe(1);
    const revoked = await call(null, 'DELETE', `/api/shares/${share.id}`, undefined, {
      Authorization: `Bearer ${share.token}`,
    });
    expect(revoked.status).toBe(204);
    store.create('share', data, NOW, 'ada');
    store.close();
    // Opening it again changes nothing.
    new Store(path, 1_000_000).close();
    expect(owners('items')).toEqual(['ada']);
    expect(owners('rooms')).toEqual([null]);
  });

  it('counts account trips in the total after a restart', () => {
    const data = JSON.stringify(trip());
    const first = new Store(path, 1_000_000);
    first.saveTrip('ada', 'trip-1', data, null);
    first.close();
    const second = new Store(path, Buffer.byteLength(data));
    expect(() => second.create('share', 'x', NOW)).toThrow('no room');
    second.close();
  });
});

describe('account trips and who is meant', () => {
  it('reads and changes nothing when someone else is signed in', async () => {
    const { call, save, list } = setUp();
    const meant = (who: 'ada' | 'ben') => ({ 'X-Roadtrip-User': publicId(who) });
    const body = { trip: trip(), revision: null };

    const wrong = await call('ben', 'PUT', '/api/account/trips/trip-1', body, meant('ada'));
    expect(await code(wrong)).toEqual([409, 'user-changed']);
    expect(await list('ben')).toEqual([]);

    expect((await call('ada', 'PUT', '/api/account/trips/trip-1', body, meant('ada'))).status).toBe(
      201,
    );
    for (const [method, url] of [
      ['GET', '/api/account/trips'],
      ['GET', '/api/account/trips/trip-1'],
      ['DELETE', '/api/account/trips/trip-1'],
    ]) {
      expect(await code(await call('ada', method, url, undefined, meant('ben')))).toEqual([
        409,
        'user-changed',
      ]);
    }
    await save('ben', trip(), null);
    expect(await list('ada')).toHaveLength(1);
  });
});

describe('account vehicles', () => {
  const wagon = { id: 'wagon', kind: 'fuel', name: 'Wagon', mpg: 30, tankGallons: 12 };
  const put = (
    who: Who,
    value: unknown,
    revision: string | null = null,
    id = 'wagon',
    headers?: Record<string, string>,
  ) =>
    // Set up per test below.
    ({ who, value, revision, id, headers });
  const vehicles = async (call: ReturnType<typeof setUp>['call'], who: Who) =>
    (await (await call(who, 'GET', '/api/account/vehicles')).json()) as {
      vehicles: { id: string; vehicle: unknown; revision: string }[];
      usedBytes: number;
      maxBytes: number;
    };
  const send = async (
    call: ReturnType<typeof setUp>['call'],
    args: ReturnType<typeof put>,
  ): Promise<Response> =>
    call(
      args.who,
      'PUT',
      `/api/account/vehicles/${args.id}`,
      { vehicle: args.value, revision: args.revision },
      args.headers,
    );

  it('saves, lists, updates and deletes a vehicle', async () => {
    const { call } = setUp();
    const created = await send(call, put('ada', wagon));
    expect(created.status).toBe(201);
    const first = await setUpRevision(created);
    expect((await vehicles(call, 'ada')).vehicles).toEqual([
      { id: 'wagon', vehicle: wagon, revision: first },
    ]);

    const updated = await send(call, put('ada', { ...wagon, name: 'Estate' }, first));
    expect(updated.status).toBe(200);
    const second = await setUpRevision(updated);
    expect(second).not.toBe(first);
    expect(
      (await call('ada', 'DELETE', `/api/account/vehicles/wagon?revision=${first}`)).status,
    ).toBe(409);
    expect(
      (await call('ada', 'DELETE', `/api/account/vehicles/wagon?revision=${second}`)).status,
    ).toBe(204);
    expect((await call('ada', 'DELETE', '/api/account/vehicles/wagon')).status).toBe(404);
    expect((await vehicles(call, 'ada')).vehicles).toEqual([]);
  });

  it('never shows or changes another user’s vehicles', async () => {
    const { call } = setUp();
    const first = await setUpRevision(await send(call, put('ada', wagon)));
    expect((await vehicles(call, 'ben')).vehicles).toEqual([]);
    expect(await code(await call('ben', 'DELETE', '/api/account/vehicles/wagon'))).toEqual([
      404,
      'not-found',
    ]);
    expect(await code(await send(call, put('ben', wagon, first)))).toEqual([404, 'not-found']);
    expect(await code(await call(null, 'GET', '/api/account/vehicles'))).toEqual([
      401,
      'signed-out',
    ]);
    expect((await send(call, put('ben', { ...wagon, name: 'Ben’s' }))).status).toBe(201);
    expect((await vehicles(call, 'ada')).vehicles).toMatchObject([{ vehicle: wagon }]);
  });

  it('refuses a stale revision and writes nothing', async () => {
    const { call } = setUp();
    const first = await setUpRevision(await send(call, put('ada', wagon)));
    await send(call, put('ada', { ...wagon, name: 'Estate' }, first));
    expect(await code(await send(call, put('ada', { ...wagon, name: 'Mine' }, first)))).toEqual([
      409,
      'stale-revision',
    ]);
    expect(await code(await send(call, put('ada', { ...wagon, name: 'Mine' })))).toEqual([
      409,
      'stale-revision',
    ]);
    expect((await vehicles(call, 'ada')).vehicles).toMatchObject([{ vehicle: { name: 'Estate' } }]);
  });

  it('validates with parseVehicle and the id in the address', async () => {
    const { call } = setUp();
    expect((await send(call, put('ada', { ...wagon, mpg: -1 }))).status).toBe(400);
    expect((await send(call, put('ada', { ...wagon, kind: 'jet' }))).status).toBe(400);
    expect((await send(call, put('ada', wagon, null, 'other'))).status).toBe(400);
    expect((await vehicles(call, 'ada')).vehicles).toEqual([]);
  });

  it('counts vehicles in the user’s storage and the server’s', async () => {
    const bytes = Buffer.byteLength(JSON.stringify(wagon));
    const { call, save, store } = setUp({ MAX_USER_STORAGE_BYTES: String(bytes + 10) });
    await send(call, put('ada', wagon));
    expect((await vehicles(call, 'ada')).usedBytes).toBe(bytes);
    expect((await call('ada', 'GET', '/api/account/trips')).status).toBe(200);
    expect(await code(await save('ada', trip()))).toEqual([507, 'account-full']);
    expect(await code(await send(call, put('ada', { ...wagon, id: 'b' }, null, 'b')))).toEqual([
      507,
      'account-full',
    ]);
    expect((await send(call, put('ben', wagon))).status).toBe(201);
    expect(() => store.create('share', 'x'.repeat(10), NOW)).not.toThrow();
  });

  it('keeps what this version cannot read, and is deleted with the account', async () => {
    const { call, store } = setUp();
    const future = { id: 'future', kind: 'hover', name: 'Hover' };
    store.saveVehicle('ada', 'future', JSON.stringify(future), null);
    expect((await vehicles(call, 'ada')).vehicles).toMatchObject([
      { id: 'future', vehicle: future },
    ]);
    await send(call, put('ben', wagon));
    expect((await call('ada', 'DELETE', '/api/account')).status).toBe(204);
    expect((await vehicles(call, 'ada')).vehicles).toEqual([]);
    expect((await vehicles(call, 'ben')).vehicles).toHaveLength(1);
  });

  it('refuses other origins, and someone else signed in', async () => {
    const { call } = setUp();
    const OTHER = { Origin: 'http://evil.test' };
    expect(await code(await send(call, put('ada', wagon, null, 'wagon', OTHER)))).toEqual([
      403,
      'origin-not-allowed',
    ]);
    expect(await code(await call('ada', 'GET', '/api/account/vehicles', undefined, OTHER))).toEqual(
      [403, 'origin-not-allowed'],
    );
    const meant = { 'X-Roadtrip-User': publicId('ada') };
    expect(await code(await send(call, put('ben', wagon, null, 'wagon', meant)))).toEqual([
      409,
      'user-changed',
    ]);
    expect((await vehicles(call, 'ben')).vehicles).toEqual([]);
  });

  it('keeps the total after a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vehicles-'));
    try {
      const data = JSON.stringify(wagon);
      const first = new Store(join(dir, 'a.db'), 1_000_000);
      first.saveVehicle('ada', 'wagon', data, null);
      first.close();
      const second = new Store(join(dir, 'a.db'), Buffer.byteLength(data));
      expect(() => second.create('share', 'x', NOW)).toThrow('no room');
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

async function setUpRevision(response: Response): Promise<string> {
  return ((await response.json()) as { revision: string }).revision;
}
