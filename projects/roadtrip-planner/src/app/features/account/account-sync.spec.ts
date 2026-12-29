import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { createTrip, type Trip } from '@roadtrip/core';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { CoEditing } from '../coediting/co-editing';
import { TripStore } from '../trips/trip-store';
import { ACCOUNT_KEY, readAccountState } from './account-links';
import { AccountSync } from './account-sync';
import { Session, type Account, type SessionStatus } from './session';

const location = { lng: -109.55, lat: 38.57 };
const ada: Account = { id: 'ada', name: 'Ada', email: null };
const ben: Account = { id: 'ben', name: 'Ben', email: null };

/** The account routes of the server, as `projects/server` documents them. */
class FakeServer {
  readonly accounts = new Map<string, Map<string, { data: string; revision: string }>>();
  /** Whose session cookie the browser holds. */
  cookie = 'ada';
  online = true;
  /** Saves, but the answer is lost. */
  loseAnswer = false;
  refuse: { status: number; code: string } | null = null;
  readonly writes: { user: string; method: string; id: string }[] = [];
  private revisions = 0;

  of(user: string) {
    let trips = this.accounts.get(user);
    if (!trips) this.accounts.set(user, (trips = new Map()));
    return trips;
  }

  stored(user: string, id: string): Trip | undefined {
    const data = this.of(user).get(id)?.data;
    return data === undefined ? undefined : (JSON.parse(data) as Trip);
  }

  /** As another device would. */
  put(user: string, trip: Trip): void {
    this.of(user).set(trip.id, { data: JSON.stringify(trip), revision: `r${++this.revisions}` });
  }

  handle(path: string, init: RequestInit = {}): Response {
    if (!this.online) throw new TypeError('offline');
    const url = new URL(path, 'https://trips.example');
    const method = init.method ?? 'GET';
    const error = (status: number, code: string) =>
      Response.json({ error: { code, message: code } }, { status });
    if ((init.headers as Record<string, string>)['X-Roadtrip-User'] !== this.cookie) {
      return error(409, 'user-changed');
    }
    const trips = this.of(this.cookie);
    if (url.pathname === '/api/account') {
      this.writes.push({ user: this.cookie, method, id: '' });
      trips.clear();
      return new Response(null, { status: 204 });
    }
    const id = url.pathname.split('/')[4];
    if (!id) {
      return Response.json({
        trips: [...trips].map(([id, { data, revision }]) => {
          const trip = JSON.parse(data) as Trip;
          return { ...trip, id, stopCount: trip.stops.length, revision };
        }),
      });
    }
    const row = trips.get(id);
    if (method === 'GET') {
      if (!row) return error(404, 'not-found');
      return Response.json({ trip: JSON.parse(row.data) as Trip, revision: row.revision });
    }
    this.writes.push({ user: this.cookie, method, id });
    if (this.refuse) return error(this.refuse.status, this.refuse.code);
    if (method === 'DELETE') {
      if (!row) return error(404, 'not-found');
      const expected = url.searchParams.get('revision');
      if (expected && expected !== row.revision) return error(409, 'stale-revision');
      trips.delete(id);
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(init.body as string) as { trip: Trip; revision: string | null };
    const data = JSON.stringify(body.trip);
    if (!row && body.revision !== null) return error(404, 'not-found');
    if (row?.data !== data) {
      if (row && row.revision !== body.revision) return error(409, 'stale-revision');
      this.put(this.cookie, body.trip);
    }
    if (this.loseAnswer) throw new TypeError('the connection dropped');
    return Response.json({ revision: trips.get(id)!.revision }, { status: row ? 200 : 201 });
  }
}

describe('AccountSync', () => {
  let server: FakeServer;
  let user: ReturnType<typeof signal<Account | null>>;
  let status: ReturnType<typeof signal<SessionStatus>>;
  let shared: Set<string>;
  let store: TripStore;
  let sync: AccountSync;

  /** The app, started over the browser's storage. */
  async function start() {
    TestBed.resetTestingModule();
    const session = {
      server: 'https://trips.example/server',
      user,
      status,
      fetch: async (path: string, init?: RequestInit) => server.handle(path, init),
      // The app learns who the cookie now belongs to.
      refresh: async () => user.set(server.cookie === 'ada' ? ada : ben),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: Session, useValue: session },
        {
          provide: CoEditing,
          useValue: { roleIn: (id: string) => (shared.has(id) ? 'guest' : null) },
        },
      ],
    });
    store = TestBed.inject(TripStore);
    await store.ready;
    sync = TestBed.inject(AccountSync);
    await sync.refresh();
    // The trips that were here, which are not new.
    TestBed.tick();
  }

  function newBrowser() {
    globalThis.indexedDB = new IDBFactory();
    localStorage.clear();
  }

  function signIn(account: Account | null) {
    if (account) server.cookie = account.id;
    user.set(account);
    status.set(account ? 'signed-in' : 'expired');
  }

  beforeEach(() => {
    newBrowser();
    server = new FakeServer();
    user = signal<Account | null>(ada);
    status = signal<SessionStatus>('signed-in');
    shared = new Set();
  });
  afterEach(() => TestBed.resetTestingModule());

  const open = () => store.trip()!;
  const stops = (trip: Trip | undefined) => trip?.stops.map((stop) => stop.name);
  const add = (name: string) => store.addStop({ name, location });

  async function linked(): Promise<string> {
    await start();
    add('Moab');
    await sync.upload();
    return open().id;
  }

  it('saves a trip made while signed in, without being asked', async () => {
    await start();
    await store.createTrip('Coast');
    const id = open().id;
    TestBed.tick();
    add('Moab');
    await sync.refresh();
    expect(stops(server.stored('ada', id))).toEqual(['Moab']);
    expect(sync.status(id).state).toBe('saved');
    expect(sync.toAsk()).toEqual([]);
  });

  it('asks once before sending trips that were here before sign-in, and names the count', async () => {
    signIn(null);
    await start();
    add('Moab');
    await store.createTrip('Coast');
    add('Ouray');
    TestBed.tick();
    signIn(ada);
    await sync.refresh();
    expect(server.writes).toEqual([]);
    expect(sync.toAsk()).toHaveLength(2);

    await sync.upload();
    expect(server.of('ada').size).toBe(2);
    expect(sync.toAsk()).toEqual([]);
    expect(sync.status(open().id).state).toBe('saved');
  });

  it('leaves declined trips here, and asks again only about new ones', async () => {
    signIn(null);
    await start();
    add('Moab');
    TestBed.tick();
    signIn(ada);
    await sync.refresh();
    sync.decline();
    await sync.refresh();
    expect(sync.toAsk()).toEqual([]);
    expect(sync.declined()).toHaveLength(1);
    expect(server.writes).toEqual([]);

    // Made while signed out again, so it is asked about.
    signIn(null);
    await store.createTrip('Coast');
    add('Vail');
    TestBed.tick();
    signIn(ada);
    await sync.refresh();
    expect(sync.toAsk().map((trip) => trip.name)).toEqual(['Coast']);
    expect(server.writes).toEqual([]);

    // Changed their mind.
    await sync.upload(true);
    expect(server.of('ada').size).toBe(2);
  });

  it('does nothing different when signed out', async () => {
    signIn(null);
    await start();
    add('Moab');
    await store.createTrip('Coast');
    TestBed.tick();
    await sync.refresh();
    expect(server.writes).toEqual([]);
    expect(sync.toAsk()).toEqual([]);
    expect(sync.status(open().id).state).toBe('none');
  });

  it('saves a trip made offline when the server can be reached again', async () => {
    await start();
    server.online = false;
    await store.createTrip('Coast');
    const id = open().id;
    TestBed.tick();
    add('Moab');
    await sync.refresh();
    expect(sync.status(id).state).toBe('offline');

    server.online = true;
    await sync.refresh();
    expect(stops(server.stored('ada', id))).toEqual(['Moab']);
    expect(sync.status(id).state).toBe('saved');
  });

  it('brings every account trip to a fresh device, without opening any', async () => {
    const id = await linked();
    await store.createTrip('Coast');
    add('Ouray');
    TestBed.tick();
    await sync.refresh();
    const second = open().id;
    const writes = server.writes.length;
    newBrowser();
    await start();
    await sync.refresh();
    expect(new Set(store.trips().map((trip) => trip.id))).toEqual(new Set([id, second, open().id]));
    expect(stops((await store.readTrip(id))!)).toEqual(['Moab']);
    expect(sync.elsewhere()).toEqual([]);
    expect(sync.status(id).state).toBe('saved');
    expect(server.writes).toHaveLength(writes);
    // The new browser's own first trip is not saved while it is empty.
    expect(server.of('ada').size).toBe(2);
    add('Vail');
    TestBed.tick();
    await sync.refresh();
    expect(server.of('ada').size).toBe(3);
  });

  it('opens an account trip on a fresh device and saves its changes', async () => {
    const id = await linked();
    newBrowser();
    await start();
    // Brought in already, and the user's copy of it changes the account.
    expect(store.trips().map((trip) => trip.id)).toContain(id);
    await store.openTrip(id);
    expect(open().id).toBe(id);
    expect(stops(open())).toEqual(['Moab']);
    expect(sync.status(id).state).toBe('saved');
    expect(sync.elsewhere()).toEqual([]);

    add('Ouray');
    expect(sync.status(id).state).toBe('waiting');
    await sync.refresh();
    expect(stops(server.stored('ada', id))).toEqual(['Moab', 'Ouray']);
  });

  it('keeps edits made offline, through a reload, and sends them later', async () => {
    const id = await linked();
    server.online = false;
    add('Ouray');
    await sync.refresh();
    expect(sync.status(id).state).toBe('offline');

    await start();
    server.online = true;
    await sync.refresh();
    expect(stops(server.stored('ada', id))).toEqual(['Moab', 'Ouray']);
    expect(sync.status(id).state).toBe('saved');
  });

  it('brings in changes made elsewhere when there are none here', async () => {
    const id = await linked();
    const theirs = server.stored('ada', id)!;
    server.put('ada', {
      ...theirs,
      name: 'Utah',
      settings: { ...theirs.settings, travelers: 3 },
      stops: [
        { ...theirs.stops[0], id: 'first', name: 'Ouray' },
        { ...theirs.stops[0], note: 'arches', links: [{ id: 'l', url: 'https://example.com/' }] },
      ],
    });
    await sync.refresh();
    expect(open()).toEqual(server.stored('ada', id));
    expect(store.trips()).toHaveLength(1);
    expect(sync.notices()).toEqual([]);

    await start();
    expect(open()).toEqual(server.stored('ada', id));
  });

  it('keeps both copies when both changed, and says so', async () => {
    const id = await linked();
    const theirs = server.stored('ada', id)!;
    server.put('ada', { ...theirs, name: 'Elsewhere' });
    add('Ouray');
    await sync.refresh();

    const copy = open();
    expect(copy.id).not.toBe(id);
    expect(copy.name).toBe('Untitled trip (this device)');
    expect(stops(copy)).toEqual(['Moab', 'Ouray']);
    expect(store.trips()).toHaveLength(2);
    expect(await store.readTrip(id)).toEqual({ ...theirs, name: 'Elsewhere' });
    expect(server.stored('ada', id)?.name).toBe('Elsewhere');
    expect(stops(server.stored('ada', copy.id))).toEqual(['Moab', 'Ouray']);
    expect(sync.notices()[0].text).toContain('both versions are kept');

    await start();
    expect(store.trips()).toHaveLength(2);
    sync.dismiss(sync.notices()[0].id);
    expect(sync.notices()).toEqual([]);
  });

  it('keeps both when a trip here has another version in the account', async () => {
    await start();
    add('Moab');
    const id = open().id;
    server.put('ada', { ...open(), stops: [] });
    await sync.refresh();
    add('Ouray');
    await sync.upload();
    expect(stops(open())).toEqual(['Moab', 'Ouray']);
    expect(stops(await store.readTrip(id).then((trip) => trip!))).toEqual([]);
    expect(stops(server.stored('ada', id))).toEqual([]);
  });

  it('deletes everywhere, or only from this device, and does not bring back the second', async () => {
    const id = await linked();
    await store.createTrip('Coast');
    add('Ouray');
    TestBed.tick();
    await sync.refresh();
    const coast = open().id;

    // Only here.
    await sync.delete(id, () => store.deleteTrip(id));
    expect(server.of('ada').has(id)).toBe(true);
    await sync.refresh();
    await sync.refresh();
    expect(store.trips().map((trip) => trip.id)).not.toContain(id);
    expect(sync.elsewhere().map((trip) => trip.id)).toEqual([id]);
    await start();
    expect(store.trips().map((trip) => trip.id)).not.toContain(id);

    // Everywhere.
    await sync.removeFromAccount(coast);
    await sync.delete(coast, () => store.deleteTrip(coast));
    await sync.refresh();
    expect(server.of('ada').has(coast)).toBe(false);
    expect(store.trips().map((trip) => trip.id)).not.toContain(coast);

    // Added again on purpose, it stays.
    await sync.addToDevice(id);
    await sync.refresh();
    expect(store.trips().map((trip) => trip.id)).toContain(id);
    expect(sync.status(id).state).toBe('saved');
  });

  it('removes a trip deleted from the account elsewhere, if it has no unsent changes', async () => {
    const id = await linked();
    await store.createTrip('Coast');
    TestBed.tick();
    await sync.refresh();
    server.of('ada').delete(id);
    await sync.refresh();
    expect(store.trips().map((trip) => trip.id)).not.toContain(id);
    expect(sync.notices()[0].text).toContain('removed here');
    expect(sync.toAsk()).toEqual([]);
  });

  it('keeps a trip deleted elsewhere that has unsent changes, and says why', async () => {
    const id = await linked();
    server.of('ada').delete(id);
    add('Ouray');
    await sync.refresh();
    expect(store.trips().map((trip) => trip.id)).toEqual([id]);
    expect(sync.notices()[0].text).toContain('changes that were not saved');
    expect(sync.status(id).state).toBe('none');
    expect(server.of('ada').size).toBe(0);
  });

  it('saves a trip made before the session is known, without asking', async () => {
    signIn(null);
    status.set('unknown');
    await start();
    server.online = false;
    await store.createTrip('Coast');
    const id = open().id;
    add('Moab');
    TestBed.tick();

    server.online = true;
    signIn(ada);
    TestBed.tick();
    await sync.refresh();
    expect(sync.toAsk()).toEqual([]);
    expect(stops(server.stored('ada', id))).toEqual(['Moab']);
  });

  it('brings in a large account a part at a time, so that actions need not wait', async () => {
    await start();
    for (let n = 0; n < 25; n++) {
      server.put('ada', {
        ...createTrip({ now: new Date().toISOString(), name: `T${n}` }),
        id: `t${n}`,
      });
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      await sync.refresh();
      expect(store.trips()).toHaveLength(21);
      // Without asking again: the pass that added some schedules the next at once.
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(100);
        expect(store.trips()).toHaveLength(26);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let trips that cannot be brought in starve the others or loop', async () => {
    await start();
    for (let n = 0; n < 25; n++) {
      const trip = { ...createTrip({ now: new Date().toISOString(), name: `T${n}` }), id: `t${n}` };
      server.put(
        'ada',
        n < 3 ? ({ id: trip.id, stops: [], broken: true } as unknown as Trip) : trip,
      );
    }
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await sync.refresh();
    await sync.refresh();
    // The default trip and the 22 that can be read.
    expect(store.trips()).toHaveLength(23);
    // The broken ones are not asked for again.
    const handle = server.handle.bind(server);
    const asked: string[] = [];
    server.handle = (path, init) => {
      asked.push(path);
      return handle(path, init);
    };
    await sync.refresh();
    expect(asked.filter((path) => path !== '/api/account/trips')).toEqual([]);
    expect(store.trips()).toHaveLength(23);
  });

  it('tries again a trip whose body was cut off', async () => {
    await start();
    server.put('ada', { ...createTrip({ now: new Date().toISOString(), name: 'Cut' }), id: 'cut' });
    const handle = server.handle.bind(server);
    let cut = true;
    server.handle = (path, init) => {
      const response = handle(path, init);
      if (cut && path.endsWith('/cut')) {
        const body = new ReadableStream({ pull: (c) => c.error(new TypeError('dropped')) });
        return new Response(body, { status: 200 });
      }
      return response;
    };
    await sync.refresh();
    expect(store.trips().map((trip) => trip.id)).not.toContain('cut');
    cut = false;
    await sync.refresh();
    expect(store.trips().map((trip) => trip.id)).toContain('cut');
  });

  it('does not give trips made before the session was known to a later user', async () => {
    signIn(null);
    status.set('unknown');
    await start();
    await store.createTrip('Coast');
    add('Moab');
    TestBed.tick();
    // The server answers that nobody is signed in.
    status.set('anonymous');
    TestBed.tick();
    signIn(ben);
    TestBed.tick();
    await sync.refresh();
    expect(server.of('ben').size).toBe(0);
    expect(sync.toAsk().map((trip) => trip.name)).toEqual(['Coast']);
  });

  it('keeps device-only removals while the account cannot be listed', async () => {
    const id = await linked();
    await sync.delete(id, () => store.deleteTrip(id));
    server.online = false;
    await sync.refresh();
    expect(readAccountState(window).off[id]).toBe('ada');
  });

  it('forgets a device-only removal once the account no longer holds the trip', async () => {
    const id = await linked();
    await sync.delete(id, () => store.deleteTrip(id));
    expect(readAccountState(window).off[id]).toBe('ada');
    server.of('ada').delete(id);
    await sync.refresh();
    expect(readAccountState(window).off).toEqual({});
  });

  it('keeps both versions when a linked trip changed on both sides, while pulling others', async () => {
    const id = await linked();
    const theirs = server.stored('ada', id)!;
    server.put('ada', { ...theirs, name: 'Elsewhere' });
    server.put('ada', {
      ...createTrip({ now: new Date().toISOString(), name: 'Other' }),
      id: 'other',
    });
    add('Ouray');
    await sync.refresh();
    expect(store.trips().map((trip) => trip.id)).toContain('other');
    const all = await Promise.all(store.trips().map((trip) => store.readTrip(trip.id)));
    expect(all.some((trip) => stops(trip ?? undefined)?.join() === 'Moab,Ouray')).toBe(true);
    expect(sync.notices()[0].text).toContain('both versions are kept');
  });

  it('keeps a new trip here when the account is full, and the others syncing', async () => {
    await start();
    server.refuse = { status: 507, code: 'account-full' };
    await store.createTrip('Coast');
    const id = open().id;
    TestBed.tick();
    await sync.refresh();
    expect(sync.status(id).state).toBe('failed');
    expect(sync.status(id).full).toBe(true);
    expect(store.trips().map((trip) => trip.id)).toContain(id);

    server.refuse = null;
    await sync.refresh();
    expect(sync.status(id).state).toBe('saved');
  });

  it('sends nothing of one account to another, whoever signs in', async () => {
    const id = await linked();
    signIn(ben);
    await sync.refresh();
    expect(sync.toAsk()).toEqual([]);
    expect(sync.status(id).state).toBe('other');
    await sync.upload();
    expect(server.of('ben').size).toBe(0);

    await store.createTrip('Bens');
    const bens = open().id;
    TestBed.tick();
    await sync.refresh();
    expect(server.of('ben').has(bens)).toBe(true);
    expect(server.of('ben').has(id)).toBe(false);
    expect(server.of('ada').has(bens)).toBe(false);
  });

  it('knows its own save again when the answer was lost', async () => {
    const id = await linked();
    server.loseAnswer = true;
    add('Ouray');
    await sync.refresh();
    server.loseAnswer = false;
    add('Vail');
    await sync.refresh();
    expect(store.trips()).toHaveLength(1);
    expect(stops(server.stored('ada', id))).toEqual(['Moab', 'Ouray', 'Vail']);
  });

  it('does not re-create a trip that was removed elsewhere', async () => {
    const id = await linked();
    server.of('ada').delete(id);
    add('Ouray');
    await sync.refresh();
    await sync.refresh();
    expect(server.of('ada').size).toBe(0);
    expect(stops(open())).toEqual(['Moab', 'Ouray']);
    expect(sync.status(id).state).toBe('none');
    expect(sync.notices()[0].text).toContain('removed from your account');
  });

  it('deletes all account data, keeping this browser’s trips unlinked', async () => {
    const id = await linked();
    signIn(ben);
    await store.createTrip('Bens');
    const bens = open().id;
    TestBed.tick();
    await sync.refresh();
    signIn(ada);
    await sync.refresh();

    await sync.removeAll('ada');
    expect(server.of('ada').size).toBe(0);
    expect(server.of('ben').size).toBe(1);
    expect(sync.status(id).state).toBe('none');
    expect(readAccountState(window).links[bens]?.user).toBe('ben');
    expect(store.trips()).toHaveLength(2);
    expect(sync.trips()).toEqual([]);
    await sync.refresh();
    expect(server.of('ada').size).toBe(0);
  });

  it('deletes nothing for a user who is no longer the one signed in', async () => {
    await linked();
    signIn(ben);
    await store.createTrip('Bens');
    TestBed.tick();
    await sync.refresh();

    await expect(sync.removeAll('ada')).rejects.toThrow('no longer signed in as before');
    expect(server.of('ada').size).toBe(1);
    expect(server.of('ben').size).toBe(1);
  });

  it('does not upload again, on another device, what was deleted with the account', async () => {
    const id = await linked();
    server.online = false;
    add('Ouray');
    // Another device deletes everything.
    server.of('ada').clear();
    server.online = true;
    await start();
    add('Ouray');
    await sync.refresh();
    expect(server.of('ada').size).toBe(0);
    expect(sync.status(id).state).toBe('none');
    expect(sync.notices()[0].text).toContain('removed from your account');
  });

  it('asks before sending again what may have arrived and been deleted', async () => {
    await start();
    add('Moab');
    server.loseAnswer = true;
    await sync.upload();
    server.loseAnswer = false;
    server.of('ada').clear();
    await sync.refresh();
    await sync.refresh();
    expect(server.of('ada').size).toBe(0);
    expect(sync.status(open().id).state).toBe('none');
    expect(sync.notices()[0].text).toContain('Save to account');
  });

  it('tries a refused first save again by itself', async () => {
    await start();
    add('Moab');
    server.refuse = { status: 507, code: 'account-full' };
    await sync.upload();
    server.refuse = null;
    await sync.refresh();
    expect(server.of('ada').size).toBe(1);
    expect(sync.status(open().id).state).toBe('saved');
  });

  it('uploads nothing for another user, or after signing out', async () => {
    const id = await linked();
    const writes = server.writes.length;
    signIn(null);
    add('Ouray');
    await sync.refresh();
    expect(sync.status(id).state).toBe('signed-out');

    signIn(ben);
    await sync.refresh();
    expect(sync.status(id).state).toBe('other');
    expect(sync.elsewhere()).toEqual([]);
    expect(sync.notices()).toEqual([]);
    expect(server.writes).toHaveLength(writes);
    expect(server.of('ben').size).toBe(0);

    signIn(ada);
    await sync.refresh();
    expect(stops(server.stored('ada', id))).toEqual(['Moab', 'Ouray']);
  });

  it('is refused by the server when the session changed in another tab', async () => {
    const id = await linked();
    add('Ouray');
    // The cookie is Ben's now, and the app has not heard.
    server.cookie = 'ben';
    await sync.refresh();
    expect(server.of('ben').size).toBe(0);
    expect(user()).toBe(ben);
    expect(sync.status(id).state).toBe('other');
    expect(stops(server.stored('ada', id))).toEqual(['Moab']);
  });

  it('does not show one user the list of another', async () => {
    const id = await linked();
    await store.createTrip();
    await store.deleteTrip(id);
    await sync.refresh();
    expect(sync.elsewhere()).toHaveLength(1);
    server.online = false;
    signIn(ben);
    expect(sync.trips()).toBeNull();
    expect(sync.elsewhere()).toEqual([]);
  });

  it('removes from the account only the version it knows', async () => {
    const id = await linked();
    const theirs = server.stored('ada', id)!;
    server.put('ada', { ...theirs, name: 'Changed' });
    await expect(sync.removeFromAccount(id)).rejects.toThrow('nothing was removed');
    expect(server.of('ada').size).toBe(1);

    await sync.refresh();
    await sync.removeFromAccount(id);
    expect(server.of('ada').size).toBe(0);
    expect(open().id).toBe(id);
    expect(sync.status(id).state).toBe('none');
    expect(readAccountState(window).links).toEqual({});
  });

  it('leaves a shared trip and the account copy alone when they differ', async () => {
    const id = await linked();
    shared.add(id);
    const theirs = server.stored('ada', id)!;
    server.put('ada', { ...theirs, name: 'From my phone' });
    await sync.refresh();
    expect(sync.status(id).state).toBe('conflict');
    expect(open().name).toBe('Untitled trip');
    add('Ouray');
    await sync.refresh();
    expect(server.stored('ada', id)?.name).toBe('From my phone');

    await sync.keepBoth(id);
    expect(open().id).toBe(id);
    expect(stops(server.stored('ada', id))).toEqual(['Moab', 'Ouray']);
    expect(store.trips().map((trip) => trip.name)).toContain('From my phone (from account)');
    expect([...server.of('ada').keys()]).toHaveLength(2);
  });

  it('says why a trip is not saved, and tries a too large one again only once changed', async () => {
    const id = await linked();
    server.refuse = { status: 413, code: 'too-large' };
    add('Ouray');
    await sync.refresh();
    expect(sync.status(id).message).toContain('too large');
    const writes = server.writes.length;
    await sync.refresh();
    expect(server.writes).toHaveLength(writes);

    server.refuse = { status: 507, code: 'account-full' };
    add('Vail');
    await sync.refresh();
    expect(sync.status(id).message).toContain('account is full');
    server.refuse = null;
    await sync.refresh();
    expect(sync.status(id).state).toBe('saved');
  });

  it('forgets nothing when the browser cannot keep the record, and then sends nothing', async () => {
    signIn(null);
    await start();
    add('Moab');
    TestBed.tick();
    signIn(ada);
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key) => {
      if (key === ACCOUNT_KEY) throw new Error('full');
    });
    try {
      await expect(sync.upload()).rejects.toThrow('nothing was sent');
      expect(server.writes).toEqual([]);
    } finally {
      set.mockRestore();
    }
  });

  it('says a shared conflict lasts until both versions are kept, however much is edited', async () => {
    const id = await linked();
    shared.add(id);
    server.put('ada', { ...server.stored('ada', id)!, name: 'From my laptop' });
    // The others bring the laptop's change, then more of their own.
    store.rename('From my laptop');
    add('Ouray');
    await sync.refresh();
    add('Vail');
    await sync.refresh();
    expect(sync.status(id).state).toBe('conflict');
    expect(sync.status(id).message).toContain('not saved to your account until you choose');
    expect(stops(server.stored('ada', id))).toEqual(['Moab']);
  });

  it('does not call a trip saved that has unsent changes and is not open', async () => {
    const id = await linked();
    await store.createTrip();
    await sync.refresh();
    expect(sync.status(id).state).toBe('saved');
    server.refuse = { status: 429, code: 'rate-limited' };
    await store.renameTrip(id, 'Renamed, unsent');
    expect(sync.status(id).state).toBe('waiting');
    await sync.refresh();
    expect(sync.status(id).state).toBe('waiting');

    await start();
    expect(sync.status(id).state).toBe('waiting');
    server.refuse = null;
    await sync.refresh();
    expect(sync.status(id).state).toBe('saved');
  });

  // jsdom has no Web Locks, like a page served over plain HTTP.
  it.each(['PUT', 'GET'])('does not undo an unlink made in another tab during a %s', async (on) => {
    const id = await linked();
    const handle = server.handle.bind(server);
    server.handle = (path, init) => {
      const response = handle(path, init);
      if ((init?.method ?? 'GET') === on && path.endsWith(id)) {
        localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ links: {}, notices: [] }));
      }
      return response;
    };
    if (on === 'GET') server.put('ada', { ...server.stored('ada', id)!, name: 'Elsewhere' });
    else add('Ouray');
    await sync.refresh();
    expect(readAccountState(window).links).toEqual({});
    expect(open().name).toBe('Untitled trip');
  });

  it('waits as long as the server asks before trying again', async () => {
    const id = await linked();
    const handle = server.handle.bind(server);
    let requests = 0;
    server.handle = (path, init) => {
      requests++;
      if (init?.method !== 'PUT') return handle(path, init);
      const error = { code: 'rate-limited', message: 'Too many requests.' };
      return Response.json({ error }, { status: 429, headers: { 'Retry-After': '600' } });
    };
    add('Ouray');
    await sync.refresh();
    const asked = requests;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      // Coming back online would ask at once.
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(500_000);
      expect(requests).toBe(asked);
    } finally {
      vi.useRealTimers();
    }
    expect(sync.status(id).state).toBe('waiting');
  });

  it.each(['pulled here', 'not yet seen here', 'being pulled'])(
    'removes no version of the account copy that a dialog did not show: %s',
    async (when) => {
      const id = await linked();
      const seen = sync.revisionOf(id);
      server.put('ada', { ...server.stored('ada', id)!, name: 'Other device' });
      add('Ouray');
      if (when === 'pulled here') await sync.refresh();
      // Queued behind the pass that forks.
      if (when === 'being pulled') void sync.refresh();
      await expect(sync.removeFromAccount(id, seen)).rejects.toThrow('nothing was removed');
      expect(server.stored('ada', id)?.name).toBe('Other device');
    },
  );

  it('removes nothing while the server cannot be reached', async () => {
    const id = await linked();
    const seen = sync.revisionOf(id);
    server.online = false;
    await expect(sync.removeFromAccount(id, seen)).rejects.toThrow('could not be reached');
    expect(server.of('ada').size).toBe(1);
    expect(readAccountState(window).links[id]).toBeDefined();
  });
});
