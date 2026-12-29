import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Vehicle, VehicleDraft } from '@roadtrip/core';
import { Session, type Account, type SessionStatus } from '../account/session';
import { VEHICLES_KEY, VehicleStore } from './vehicle-store';
import { VEHICLE_CHECK_MS, VehicleSync } from './vehicle-sync';

const ada: Account = { id: 'ada', name: 'Ada', email: null };
const ben: Account = { id: 'ben', name: 'Ben', email: null };

const car = (name: string, mpg = 30, tankGallons = 10): VehicleDraft => ({
  kind: 'fuel',
  name,
  mpg,
  tankGallons,
});

/** The vehicle routes of the server, as `projects/server` documents them. */
class FakeServer {
  readonly accounts = new Map<string, Map<string, { data: string; revision: string }>>();
  /** Whose session cookie the browser holds. */
  cookie = 'ada';
  online = true;
  /** Saves, but the answer is lost. */
  loseAnswer = false;
  /** Saves are refused with this status. */
  refuse: number | null = null;
  /** Holds back the answer to the next save until it settles. */
  hold: Promise<void> | null = null;
  readonly writes: { user: string; method: string; id: string }[] = [];
  private revisions = 0;

  of(user: string) {
    let vehicles = this.accounts.get(user);
    if (!vehicles) this.accounts.set(user, (vehicles = new Map()));
    return vehicles;
  }

  names(user: string): string[] {
    return [...this.of(user).values()].map(({ data }) => (JSON.parse(data) as Vehicle).name).sort();
  }

  /** As another device would. */
  put(user: string, vehicle: unknown): void {
    const { id } = vehicle as Vehicle;
    this.of(user).set(id, { data: JSON.stringify(vehicle), revision: `r${++this.revisions}` });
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
          revision,
          vehicle: JSON.parse(data) as unknown,
        })),
      });
    }
    this.writes.push({ user: this.cookie, method, id });
    const row = vehicles.get(id);
    if (method === 'DELETE') {
      if (!row) return error(404, 'not-found');
      const expected = url.searchParams.get('revision');
      if (expected !== null && expected !== row.revision) return error(409, 'stale-revision');
      vehicles.delete(id);
      return new Response(null, { status: 204 });
    }
    if (this.refuse) return error(this.refuse, 'account-full');
    const body = JSON.parse(init.body as string) as { vehicle: Vehicle; revision: string | null };
    if (!row && body.revision !== null) return error(404, 'not-found');
    if (row?.data !== JSON.stringify(body.vehicle)) {
      if (row && row.revision !== body.revision) return error(409, 'stale-revision');
      this.put(this.cookie, body.vehicle);
    }
    if (this.loseAnswer) throw new TypeError('the connection dropped');
    return Response.json({ revision: vehicles.get(id)!.revision }, { status: row ? 200 : 201 });
  }
}

describe('VehicleSync', () => {
  let server: FakeServer;
  let user: ReturnType<typeof signal<Account | null>>;
  let status: ReturnType<typeof signal<SessionStatus>>;
  let store: VehicleStore;
  let sync: VehicleSync;

  /** The app, started over the browser's storage. */
  async function start() {
    TestBed.resetTestingModule();
    const session = {
      server: 'https://trips.example/server',
      user,
      status,
      fetch: async (path: string, init?: RequestInit) => {
        const response = server.handle(path, init);
        if (init?.method === 'PUT' && server.hold) {
          const held = server.hold;
          server.hold = null;
          await held;
        }
        return response;
      },
      // The app learns who the cookie now belongs to.
      refresh: async () => user.set(server.cookie === 'ada' ? ada : ben),
    };
    TestBed.configureTestingModule({ providers: [{ provide: Session, useValue: session }] });
    store = TestBed.inject(VehicleStore);
    sync = TestBed.inject(VehicleSync);
    // The effects' first run, which would otherwise happen at any later moment.
    TestBed.tick();
    await sync.refresh();
  }

  function signIn(account: Account | null) {
    if (account) server.cookie = account.id;
    user.set(account);
    status.set(account ? 'signed-in' : 'expired');
  }

  beforeEach(() => {
    localStorage.clear();
    server = new FakeServer();
    user = signal<Account | null>(ada);
    status = signal<SessionStatus>('signed-in');
  });
  afterEach(() => TestBed.resetTestingModule());

  const names = () => store.vehicles().map((vehicle) => vehicle.name);

  /** A vehicle saved here and to Ada's account. */
  async function linked(name = 'Wagon'): Promise<Vehicle> {
    await start();
    const vehicle = store.save(car(name));
    sync.link(vehicle.id, 'ada');
    await sync.refresh();
    return vehicle;
  }

  it('uploads nothing until a vehicle is saved to the account', async () => {
    await start();
    const { id } = store.save(car('Wagon'));
    await sync.refresh();
    expect(server.writes).toEqual([]);
    expect(sync.status(id).state).toBe('none');

    sync.link(id, 'ada');
    await sync.refresh();
    expect(server.names('ada')).toEqual(['Wagon']);
    expect(sync.status(id).state).toBe('saved');
  });

  it('brings account vehicles to a fresh device and chooses the one that goes farthest', async () => {
    await start();
    const ev: VehicleDraft = {
      kind: 'electric',
      name: 'EV',
      rangeMiles: 500,
      batteryKwh: 100,
      maxChargeKw: 150,
      connectors: ['ccs'],
    };
    for (const draft of [car('Small', 30, 10), ev, car('Van', 18, 25)]) {
      sync.link(store.save(draft).id, 'ada');
    }
    await sync.refresh();

    localStorage.clear();
    await start();
    expect(names().sort()).toEqual(['EV', 'Small', 'Van']);
    expect(store.selected()!.name).toBe('EV');
  });

  it('never overrides a chosen vehicle, or the choice of none', async () => {
    await linked();
    server.put('ada', { ...car('Tanker', 30, 100), id: 'tanker' });

    store.select(null);
    await sync.refresh();
    expect(names()).toEqual(['Wagon', 'Tanker']);
    expect(store.selected()).toBeNull();

    const own = store.save(car('Own', 20, 5));
    await sync.refresh();
    expect(store.selected()!.id).toBe(own.id);
  });

  it('keeps an edit made offline, through a reload, and sends it later', async () => {
    const { id } = await linked();
    server.online = false;
    store.save(car('Wagon', 40), id);
    await sync.refresh();
    expect(sync.status(id).state).toBe('offline');

    await start();
    server.online = true;
    await sync.refresh();
    expect(JSON.parse(server.of('ada').get(id)!.data).mpg).toBe(40);
    expect(sync.status(id).state).toBe('saved');
  });

  it('takes a change made on another device', async () => {
    const { id } = await linked();
    server.put('ada', { ...car('Renamed'), id });
    await sync.refresh();
    expect(names()).toEqual(['Renamed']);
    expect(store.selected()!.id).toBe(id);
    expect(sync.notices()).toEqual([]);
  });

  it('keeps both versions when both sides changed, and says so', async () => {
    const { id } = await linked();
    server.put('ada', { ...car('Wagon', 25), id });
    store.save(car('Wagon', 40), id);
    await sync.refresh();
    await sync.refresh();

    expect(names()).toEqual(['Wagon', 'Wagon (this device)']);
    expect(store.selected()!.name).toBe('Wagon (this device)');
    expect(server.names('ada')).toEqual(['Wagon', 'Wagon (this device)']);
    expect(sync.notices()[0].text).toContain('both are kept');
    sync.dismiss(sync.notices()[0].id);
    expect(sync.notices()).toEqual([]);
  });

  it('recognizes its own save when the answer was lost', async () => {
    await start();
    const { id } = store.save(car('Wagon'));
    server.loseAnswer = true;
    sync.link(id, 'ada');
    await sync.refresh();
    server.loseAnswer = false;
    await sync.refresh();
    expect(names()).toEqual(['Wagon']);
    expect(sync.status(id).state).toBe('saved');
  });

  it('keeps a vehicle removed elsewhere and does not upload it again', async () => {
    const { id } = await linked();
    server.of('ada').clear();
    store.save(car('Wagon', 40), id);
    await sync.refresh();
    await sync.refresh();
    expect(server.names('ada')).toEqual([]);
    expect(names()).toEqual(['Wagon']);
    expect(sync.status(id).state).toBe('none');
    expect(sync.notices()[0].text).toContain('removed from your account elsewhere');
  });

  it('never sends one user’s vehicles to another’s account', async () => {
    const { id } = await linked();
    server.online = false;
    store.save(car('Wagon', 40), id);
    const pending = store.save(car('Pending'));
    sync.link(pending.id, 'ada');
    server.online = true;
    server.writes.length = 0;

    signIn(ben);
    await sync.refresh();
    expect(server.writes).toEqual([]);
    expect(server.names('ben')).toEqual([]);
    expect(sync.status(id).state).toBe('other');
    // What was confirmed for Ada does nothing for Ben.
    expect(() => sync.unlink(id, 'ada')).toThrow('no longer signed in');
    expect(() => sync.delete(id, 'ada')).toThrow('no longer signed in');
    expect(() => sync.link(store.save(car('Late')).id, 'ada')).toThrow('no longer signed in');
    await expect(sync.removeFromAccount(id, 'ada', 'r1')).rejects.toThrow('no longer signed in');

    // Deleted by Ben, it goes from this browser only, and comes back for Ada.
    sync.delete(id, null);
    await sync.refresh();
    signIn(ada);
    await sync.refresh();
    expect(names()).toContain('Wagon');
    expect(server.names('ada')).toEqual(['Pending', 'Wagon']);
  });

  it('sends nothing when the cookie changes under an open page', async () => {
    const { id } = await linked();
    server.writes.length = 0;
    server.cookie = 'ben';
    store.save(car('Wagon', 40), id);
    await sync.refresh();
    await sync.refresh();
    expect(server.writes).toEqual([]);
    expect(server.names('ben')).toEqual([]);
  });

  it('deletes from the account later when offline, unless it changed meanwhile', async () => {
    const first = await linked('One');
    const second = store.save(car('Two'));
    sync.link(second.id, 'ada');
    await sync.refresh();

    server.online = false;
    // Nobody is known after a reload without a network.
    user.set(null);
    status.set('unknown');
    sync.delete(first.id, 'ada');
    sync.delete(second.id, 'ada');
    server.put('ada', { ...car('Two changed'), id: second.id });
    server.online = true;
    signIn(ada);
    await sync.refresh();
    await sync.refresh();

    expect(server.names('ada')).toEqual(['Two changed']);
    expect(names()).toEqual(['Two changed']);
    expect(sync.notices()[0].text).toContain('changed elsewhere');
  });

  it('removes from the account and keeps the vehicle here', async () => {
    const { id } = await linked();
    sync.unlink(id, 'ada');
    await sync.refresh();
    await sync.refresh();
    expect(server.names('ada')).toEqual([]);
    expect(names()).toEqual(['Wagon']);
    expect(sync.status(id).state).toBe('none');
    expect(sync.notices()).toEqual([]);
  });

  it('does not try a refused save again until the next check', async () => {
    vi.useFakeTimers();
    try {
      await start();
      // The pass that the start asked for.
      await vi.advanceTimersByTimeAsync(0);
      const { id } = store.save(car('Wagon'));
      server.refuse = 507;
      sync.link(id, 'ada');
      await vi.advanceTimersByTimeAsync(VEHICLE_CHECK_MS - 1_000);
      expect(server.writes).toHaveLength(1);
      expect(sync.status(id).state).toBe('failed');
      server.refuse = null;
      await vi.advanceTimersByTimeAsync(VEHICLE_CHECK_MS);
      expect(sync.status(id).state).toBe('saved');
      // Nothing more is written once in step.
      await vi.advanceTimersByTimeAsync(5 * VEHICLE_CHECK_MS);
      expect(server.writes).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  for (const action of ['delete', 'unlink'] as const) {
    for (const first of [true, false]) {
      const save = first ? 'the first save' : 'a save';
      it(`does not lose a ${action} made while ${save} is on its way`, async () => {
        await start();
        const { id } = store.save(car('Wagon'));
        let answer!: () => void;
        const hold = () => (server.hold = new Promise<void>((done) => (answer = done)));
        if (first) hold();
        sync.link(id, 'ada');
        if (!first) {
          await sync.refresh();
          hold();
          store.save(car('Wagon', 40), id);
        }
        const sent = server.writes.length;
        const pass = sync.refresh();
        await vi.waitFor(() => expect(server.writes.length).toBe(sent + 1));
        sync[action](id, 'ada');
        answer();
        await pass;
        await sync.refresh();
        await sync.refresh();

        expect(server.names('ada')).toEqual([]);
        expect(names()).toEqual(action === 'delete' ? [] : ['Wagon']);
        expect(store.links()).toEqual({});
        expect(sync.notices()).toEqual([]);
      });
    }
  }

  it('takes the next vehicle after the chosen one is deleted', async () => {
    const { id } = await linked();
    server.put('ada', { ...car('Tanker', 30, 100), id: 'tanker' });
    await sync.refresh();
    sync.delete(id, 'ada');
    await sync.refresh();
    expect(store.selected()!.id).toBe('tanker');
  });

  it('keeps entries it cannot read, here and on the server', async () => {
    const newer = { id: 'hydrogen', kind: 'hydrogen', name: 'Future' };
    server.put('ada', newer);
    localStorage.setItem(VEHICLES_KEY, JSON.stringify({ vehicles: [{ ...newer, id: 'local' }] }));
    await linked();
    expect(server.writes.map((write) => write.id)).not.toContain('hydrogen');
    expect(server.of('ada').has('hydrogen')).toBe(true);
    expect(JSON.parse(localStorage.getItem(VEHICLES_KEY)!).vehicles).toContainEqual({
      ...newer,
      id: 'local',
    });
    expect(names()).toEqual(['Wagon']);
  });
});
