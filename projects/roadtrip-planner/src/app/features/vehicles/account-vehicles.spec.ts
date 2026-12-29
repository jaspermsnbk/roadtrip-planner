import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Vehicle, VehicleDraft } from '@roadtrip/core';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { Session, type Account, type SessionStatus } from '../account/session';
import { TripStore } from '../trips/trip-store';
import { AccountVehicles, VEHICLE_ACCOUNT_KEY } from './account-vehicles';
import { VEHICLES_KEY, VehicleStore } from './vehicle-store';

const ada: Account = { id: 'ada', name: 'Ada', email: null };
const ben: Account = { id: 'ben', name: 'Ben', email: null };

const wagon: VehicleDraft = { kind: 'fuel', name: 'Wagon', mpg: 30, tankGallons: 12 }; // 360 mi
const van: VehicleDraft = { kind: 'fuel', name: 'Van', mpg: 18, tankGallons: 25 }; // 450 mi
const ev: VehicleDraft = {
  kind: 'electric',
  name: 'Bolt',
  rangeMiles: 250,
  batteryKwh: 65,
  maxChargeKw: 55,
  connectors: ['ccs'],
};

/** The vehicle routes of the server, as `projects/server` documents them. */
class FakeServer {
  readonly accounts = new Map<string, Map<string, { data: string; revision: string }>>();
  /** Whose session cookie the browser holds. */
  cookie = 'ada';
  online = true;
  /** Saves, but the answer is lost. */
  loseAnswer = false;
  readonly writes: { user: string; method: string; id: string }[] = [];
  private revisions = 0;

  of(user: string) {
    let vehicles = this.accounts.get(user);
    if (!vehicles) this.accounts.set(user, (vehicles = new Map()));
    return vehicles;
  }

  stored(user: string, id: string): Vehicle | undefined {
    const data = this.of(user).get(id)?.data;
    return data === undefined ? undefined : (JSON.parse(data) as Vehicle);
  }

  /** As another device, or a newer version of the app, would. */
  put<T extends { readonly id: string }>(user: string, vehicle: T): void {
    this.of(user).set(vehicle.id, {
      data: JSON.stringify(vehicle),
      revision: `r${++this.revisions}`,
    });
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
    const vehicles = this.of(this.cookie);
    const id = url.pathname.split('/')[4];
    if (!id) {
      return Response.json({
        vehicles: [...vehicles].map(([id, { data, revision }]) => ({
          id,
          vehicle: JSON.parse(data) as unknown,
          revision,
        })),
      });
    }
    const row = vehicles.get(id);
    this.writes.push({ user: this.cookie, method, id });
    if (method === 'DELETE') {
      if (!row) return error(404, 'not-found');
      const expected = url.searchParams.get('revision');
      if (expected && expected !== row.revision) return error(409, 'stale-revision');
      vehicles.delete(id);
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(init.body as string) as { vehicle: Vehicle; revision: string | null };
    const data = JSON.stringify(body.vehicle);
    if (!row && body.revision !== null) return error(404, 'not-found');
    if (row?.data !== data) {
      if (row && row.revision !== body.revision) return error(409, 'stale-revision');
      this.put(this.cookie, body.vehicle);
    }
    if (this.loseAnswer) throw new TypeError('the connection dropped');
    return Response.json({ revision: vehicles.get(id)!.revision }, { status: row ? 200 : 201 });
  }
}

describe('AccountVehicles', () => {
  let server: FakeServer;
  let user: ReturnType<typeof signal<Account | null>>;
  let status: ReturnType<typeof signal<SessionStatus>>;
  let vehicles: VehicleStore;
  let sync: AccountVehicles;
  let trips: TripStore;

  /** The app, started over the browser's storage. */
  async function start() {
    TestBed.resetTestingModule();
    const session = {
      server: 'https://trips.example/server',
      user,
      status,
      fetch: async (path: string, init?: RequestInit) => server.handle(path, init),
      refresh: async () => user.set(server.cookie === 'ada' ? ada : ben),
    };
    TestBed.configureTestingModule({ providers: [{ provide: Session, useValue: session }] });
    trips = TestBed.inject(TripStore);
    await trips.ready;
    vehicles = TestBed.inject(VehicleStore);
    sync = TestBed.inject(AccountVehicles);
    await sync.refresh();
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

  const names = () => vehicles.vehicles().map(({ name }) => name);
  const idOf = (name: string) => vehicles.vehicles().find((v) => v.name === name)!.id;

  beforeEach(() => {
    newBrowser();
    server = new FakeServer();
    user = signal<Account | null>(ada);
    status = signal<SessionStatus>('signed-in');
  });
  afterEach(() => TestBed.resetTestingModule());

  async function linked(): Promise<string> {
    await start();
    const { id } = vehicles.save(wagon);
    await sync.link(id);
    return id;
  }

  it('uploads nothing until a vehicle is linked', async () => {
    await start();
    const { id } = vehicles.save(wagon);
    await sync.refresh();
    expect(server.writes).toEqual([]);
    expect(sync.status(id).state).toBe('none');

    await sync.link(id);
    expect(server.stored('ada', id)).toEqual({ ...wagon, id });
    expect(sync.status(id).state).toBe('saved');
  });

  it('brings a saved vehicle to a fresh device with no step to add it', async () => {
    const id = await linked();
    newBrowser();
    await start();
    expect(vehicles.vehicles()).toEqual([{ ...wagon, id }]);
    expect(sync.status(id).state).toBe('saved');
    expect(vehicles.selected()?.id).toBe(id);

    // Edits made there go back.
    vehicles.save({ ...wagon, mpg: 31 }, id);
    expect(sync.status(id).state).toBe('waiting');
    await sync.refresh();
    expect(server.stored('ada', id)).toMatchObject({ mpg: 31 });
  });

  it('selects the account vehicle with the longest range, gas or electric, by default', async () => {
    await start();
    for (const draft of [wagon, van, ev]) await sync.link(vehicles.save(draft).id);
    // 360 mi, 450 mi, 250 mi.
    newBrowser();
    await start();
    expect(names().sort()).toEqual(['Bolt', 'Van', 'Wagon']);
    expect(vehicles.selected()?.name).toBe('Van');

    server.put('ada', { id: 'big-ev', ...ev, name: 'Lucid', rangeMiles: 500 });
    newBrowser();
    await start();
    expect(vehicles.selected()?.name).toBe('Lucid');
  });

  it('never overrides a vehicle the user chose, or choosing none', async () => {
    server.put('ada', { id: 'a', ...van });
    server.put('ada', { id: 'b', ...wagon });
    await start();
    expect(vehicles.selected()?.name).toBe('Van');

    newBrowser();
    await start();
    vehicles.select('b');
    await sync.refresh();
    expect(vehicles.selected()?.name).toBe('Wagon');

    // Chose none, as with a browser that did before.
    newBrowser();
    localStorage.setItem(
      VEHICLES_KEY,
      JSON.stringify({ vehicles: [], selectedId: null, chosen: true }),
    );
    await start();
    expect(names().sort()).toEqual(['Van', 'Wagon']);
    expect(vehicles.selected()).toBeNull();
  });

  it('does not change any trip’s mpg when it brings in or selects a vehicle', async () => {
    server.put('ada', { id: 'a', ...van });
    await start();
    expect(vehicles.selected()?.name).toBe('Van');
    expect(trips.trip()!.settings.mpg).not.toBe(18);
  });

  it('keeps edits made offline, through a reload, and sends them later', async () => {
    const id = await linked();
    server.online = false;
    vehicles.save({ ...wagon, name: 'Estate' }, id);
    await sync.refresh();
    expect(sync.status(id).state).toBe('offline');

    await start();
    expect(sync.status(id).state).toBe('offline');
    server.online = true;
    await sync.refresh();
    expect(server.stored('ada', id)?.name).toBe('Estate');
    expect(sync.status(id).state).toBe('saved');
  });

  it('brings in changes made elsewhere when there are none here', async () => {
    const id = await linked();
    server.put('ada', { ...wagon, id, name: 'Estate' });
    await sync.refresh();
    expect(names()).toEqual(['Estate']);
    expect(sync.notices()).toEqual([]);
  });

  it('keeps both copies when both changed, and says so', async () => {
    const id = await linked();
    server.put('ada', { ...wagon, id, name: 'Elsewhere' });
    vehicles.save({ ...wagon, mpg: 25 }, id);
    await sync.refresh();
    // The copy is sent by the pass that follows.
    await sync.refresh();

    expect(names().sort()).toEqual(['Elsewhere', 'Wagon (this device)']);
    expect(vehicles.vehicles().find(({ id: v }) => v === id)?.name).toBe('Elsewhere');
    const copy = vehicles.vehicles().find(({ name }) => name === 'Wagon (this device)')!;
    expect(copy).toMatchObject({ mpg: 25 });
    expect(server.stored('ada', copy.id)).toEqual(copy);
    expect(server.stored('ada', id)?.name).toBe('Elsewhere');
    expect(sync.notices()[0].text).toContain('both versions are kept');
    sync.dismiss(sync.notices()[0].id);
    expect(sync.notices()).toEqual([]);
  });

  it('knows its own save again when the answer was lost', async () => {
    const id = await linked();
    server.loseAnswer = true;
    vehicles.save({ ...wagon, mpg: 31 }, id);
    await sync.refresh();
    server.loseAnswer = false;
    await sync.refresh();
    expect(vehicles.vehicles()).toHaveLength(1);
    expect(sync.notices()).toEqual([]);
    expect(sync.status(id).state).toBe('saved');
  });

  it('never uploads one user’s vehicles to another’s account', async () => {
    const id = await linked();
    // An unsent edit keeps the vehicle here when someone else signs in.
    vehicles.save({ ...wagon, mpg: 31 }, id);
    signIn(ben);
    await sync.refresh();
    expect(sync.status(id).state).toBe('other');
    await sync.refresh();
    expect(server.of('ben').size).toBe(0);
    expect(server.stored('ada', id)).toMatchObject({ mpg: 30 });
    expect(server.writes).toHaveLength(1);

    // Signed out: nothing is sent either.
    signIn(null);
    await sync.refresh();
    expect(sync.status(id).state).toBe('signed-out');
    expect(server.writes).toHaveLength(1);

    // Back as the owner, the change goes.
    signIn(ada);
    await sync.refresh();
    expect(server.stored('ada', id)).toMatchObject({ mpg: 31 });
  });

  it('shows another user only their own account vehicles', async () => {
    await linked();
    newBrowser();
    server.put('ben', { id: 'b', ...van });
    signIn(ben);
    await start();
    expect(names()).toEqual(['Van']);
  });

  it('does not link a vehicle for someone who is no longer signed in', async () => {
    await start();
    const { id } = vehicles.save(wagon);
    const pending = sync.link(id);
    signIn(ben);
    await expect(pending).rejects.toThrow('no longer signed in');
    expect(server.writes).toEqual([]);
  });

  it('deletes a vehicle from the account with it, and retries while offline', async () => {
    const id = await linked();
    expect(sync.linkOwner(id)).toBe('you');
    server.online = false;
    vehicles.remove(id);
    await sync.refresh();
    expect(server.stored('ada', id)).toBeDefined();
    server.online = true;
    await sync.refresh();
    expect(server.stored('ada', id)).toBeUndefined();
    expect(vehicles.vehicles()).toEqual([]);
  });

  it('keeps a vehicle deleted here that was changed elsewhere', async () => {
    const id = await linked();
    server.put('ada', { ...wagon, id, name: 'Elsewhere' });
    vehicles.remove(id);
    await sync.refresh();
    await sync.refresh();
    expect(names()).toEqual(['Elsewhere']);
    expect(sync.notices()[0].text).toContain('was kept in your account');
  });

  it('does not bring back an unlinked vehicle that was deleted here', async () => {
    const id = await linked();
    await sync.unlink(id);
    expect(sync.linkOwner(id)).toBeNull();
    vehicles.remove(id);
    await sync.refresh();
    expect(vehicles.vehicles()).toEqual([]);
    expect(server.stored('ada', id)).toBeDefined();
    expect(server.writes.filter(({ method }) => method === 'DELETE')).toEqual([]);
  });

  it('says whose account a vehicle is linked to', async () => {
    const id = await linked();
    signIn(ben);
    expect(sync.linkOwner(id)).toBe('other');
  });

  it('does not show one user’s imported vehicles to the next user, but keeps unsent ones', async () => {
    const id = await linked();
    const mine = vehicles.save(van).id;
    await sync.link(mine);
    vehicles.save({ ...van, mpg: 20 }, mine);
    server.put('ben', { id: 'b', ...ev });
    signIn(ben);
    await sync.refresh();
    expect(names().sort()).toEqual(['Bolt', 'Van']);
    expect(vehicles.vehicles().some((v) => v.id === id)).toBe(false);
    expect(server.stored('ada', id)).toBeDefined();
    // Back as the first user, they return.
    signIn(ada);
    await sync.refresh();
    expect(vehicles.vehicles().some((v) => v.id === id)).toBe(true);
  });

  it('unlinks a vehicle, leaving both copies and not bringing it in again', async () => {
    const id = await linked();
    await sync.unlink(id);
    vehicles.save({ ...wagon, mpg: 31 }, id);
    await sync.refresh();
    expect(sync.status(id).state).toBe('none');
    expect(vehicles.vehicles()).toHaveLength(1);
    expect(server.stored('ada', id)).toMatchObject({ mpg: 30 });
  });

  it('keeps a vehicle removed from the account elsewhere, unlinked', async () => {
    const id = await linked();
    server.of('ada').delete(id);
    await sync.refresh();
    expect(names()).toEqual(['Wagon']);
    expect(sync.status(id).state).toBe('none');
    expect(sync.notices()[0].text).toContain('removed from your account elsewhere');
  });

  it('keeps entries it cannot read, here and in the account', async () => {
    const future = { id: 'f', kind: 'hover', name: 'Hover' };
    localStorage.setItem(VEHICLES_KEY, JSON.stringify({ vehicles: [future], selectedId: null }));
    server.put('ada', future);
    const id = await linked();
    expect(names()).toEqual(['Wagon']);
    expect(server.stored('ada', 'f')).toEqual(future);
    expect(server.writes.map(({ id }) => id)).toEqual([id]);
    vehicles.save({ ...wagon, mpg: 31 }, id);
    expect(JSON.parse(localStorage.getItem(VEHICLES_KEY)!).vehicles).toContainEqual(future);
  });

  it('forgets links to a deleted account', async () => {
    const id = await linked();
    sync.forgetUser('ada');
    expect(sync.status(id).state).toBe('none');
    expect(JSON.parse(localStorage.getItem(VEHICLE_ACCOUNT_KEY)!).links).toEqual({});
  });

  it('does nothing without a server that knows the user', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: Session, useValue: { server: '', user, status } }],
    });
    const alone = TestBed.inject(AccountVehicles);
    expect(alone.available).toBe(false);
    await alone.refresh();
    expect(server.writes).toEqual([]);
  });
});
