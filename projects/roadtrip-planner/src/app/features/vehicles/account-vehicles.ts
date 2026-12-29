import {
  DOCUMENT,
  DestroyRef,
  Service,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  VEHICLE_LIMITS,
  createId,
  parseVehicle,
  vehicleRangeMeters,
  type Vehicle,
} from '@roadtrip/core';
import { AccountError, contentHash, type AccountNotice } from '../account/account-links';
import { Session, SignInRequiredError } from '../account/session';
import { VehicleStore } from './vehicle-store';

/** Edits are gathered this long before being sent: the server takes 20 writes a minute. */
export const VEHICLE_SAVE_DELAY_MS = 5_000;
export const VEHICLE_CHECK_MS = 60_000;
export const VEHICLE_ACCOUNT_KEY = 'roadtrip:account-vehicles';
const LOCK = 'roadtrip:account-vehicles-sync';
const PATH = '/api/account/vehicles';
const USER_HEADER = 'X-Roadtrip-User';

/** One vehicle saved to one user's account. */
export interface VehicleLink {
  /** `Account.id` of whose account. Nothing is ever sent for anyone else. */
  readonly user: string;
  /** The server's revision when last in step; null until the account has the vehicle. */
  readonly revision: string | null;
  /** `contentHash` of the vehicle when last in step: differing from it means changes to send. */
  readonly base: string | null;
  /** `contentHash` of what was last sent, to know it again if the answer was lost. */
  readonly sent: string | null;
}

interface VehicleAccountState {
  readonly links: Readonly<Record<string, VehicleLink>>;
  readonly notices: readonly AccountNotice[];
  /** Vehicles the user stopped saving to an account, by whose: never brought back in from it. */
  readonly unlinked: Readonly<Record<string, string>>;
}

/**
 * `other`: saved to another account. `signed-out`: nobody to save it for now. `waiting`: has
 * changes to send.
 */
export type VehicleSaveState =
  'none' | 'other' | 'signed-out' | 'saved' | 'waiting' | 'offline' | 'failed';

export interface VehicleSaveStatus {
  readonly state: VehicleSaveState;
  /** Fit to show the user. */
  readonly message: string;
}

interface Problem {
  readonly message: string;
  /** Set when sending the same content again cannot work. */
  readonly refused?: string;
}

interface Remote {
  readonly vehicle: Vehicle;
  readonly revision: string;
  readonly hash: string;
}

interface Listing {
  /** What this version can read. */
  readonly known: ReadonlyMap<string, Remote>;
  /** Ids of entries it cannot: they stay in the account as they are. */
  readonly unreadable: ReadonlySet<string>;
}

/** Ends a pass: nothing more can be done until something changes. */
class Halt extends Error {
  constructor(
    readonly offline: boolean,
    readonly retryMs = VEHICLE_CHECK_MS,
    /** The server asked for this long a pause. */
    readonly limited = false,
  ) {
    super('vehicle sync halted');
  }
}

const EMPTY: VehicleAccountState = { links: {}, notices: [], unlinked: {} };

function readState(window: Window): VehicleAccountState {
  try {
    const value = JSON.parse(window.localStorage.getItem(VEHICLE_ACCOUNT_KEY) ?? 'null') as Partial<
      Record<keyof VehicleAccountState, unknown>
    > | null;
    const text = (field: unknown) => field === null || typeof field === 'string';
    const links = Object.entries((value?.links ?? {}) as Record<string, VehicleLink>).filter(
      ([, link]) =>
        typeof link?.user === 'string' && [link.revision, link.base, link.sent].every(text),
    );
    const notices = Array.isArray(value?.notices) ? (value.notices as AccountNotice[]) : [];
    const unlinked = Object.entries((value?.unlinked ?? {}) as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    );
    return {
      unlinked: Object.fromEntries(unlinked),
      links: Object.fromEntries(links),
      notices: notices.filter((notice) =>
        [notice?.id, notice?.user, notice?.text].every((field) => typeof field === 'string'),
      ),
    };
  } catch {
    return EMPTY;
  }
}

const canonical = (vehicle: Vehicle) => JSON.stringify(parseVehicle(vehicle));
const hashOf = (vehicle: Vehicle) => contentHash(canonical(vehicle));
const quoted = (name: string) => `“${name}”`;

function labelled(name: string, from: string): string {
  const suffix = ` (${from})`;
  return name.slice(0, VEHICLE_LIMITS.name - suffix.length).trimEnd() + suffix;
}

/**
 * Keeps the vehicles the user chose to save to their account in step with it (T41). Account
 * vehicles come to every browser the user signs in on, with no step to add them. The browser's copy
 * is the one worked on; this sends its changes, brings in those made elsewhere, and when both
 * changed keeps both. One pass runs at a time, across tabs.
 */
@Service()
export class AccountVehicles {
  private readonly session = inject(Session);
  private readonly window = inject(DOCUMENT).defaultView!;
  private readonly store = inject(VehicleStore);
  /** Off without a server that can know the user. */
  readonly available = !!this.session.server;

  private readonly state = signal<VehicleAccountState>(readState(this.window));
  private readonly problems = signal<Readonly<Record<string, Problem>>>({});
  private readonly offline = signal(false);
  private readonly userId = computed(() => this.session.user()?.id ?? null);

  readonly notices = computed(() =>
    this.state().notices.filter(({ user }) => user === this.userId()),
  );

  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private due = Infinity;
  private destroyed = false;
  /** No pass is scheduled before this: the server's `Retry-After`. */
  private notBefore = 0;

  constructor() {
    if (!this.available) return;
    const document = this.window.document;
    const now = () => {
      if (document.visibilityState !== 'hidden') this.soon(0);
    };
    // Linking, saving or dismissing in another tab.
    const reload = ({ key }: StorageEvent) => {
      if (key === VEHICLE_ACCOUNT_KEY) this.state.set(readState(this.window));
    };
    document.addEventListener('visibilitychange', now);
    this.window.addEventListener('online', now);
    this.window.addEventListener('storage', reload);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.timer);
      document.removeEventListener('visibilitychange', now);
      this.window.removeEventListener('online', now);
      this.window.removeEventListener('storage', reload);
    });
    effect(() => {
      this.userId();
      untracked(() => {
        this.problems.set({});
        this.offline.set(false);
        this.soon(0);
      });
    });
    // Every edit, new vehicle and deletion.
    effect(() => {
      this.store.vehicles();
      untracked(() => this.soon(VEHICLE_SAVE_DELAY_MS));
    });
  }

  /** Where a vehicle of this browser stands. */
  status(vehicleId: string): VehicleSaveStatus {
    const link = this.state().links[vehicleId];
    const say = (state: VehicleSaveState, message: string) => ({ state, message });
    if (!this.available || !link) return say('none', '');
    const user = this.userId();
    if (!user) {
      return say(
        'signed-out',
        this.session.status() === 'unknown'
          ? 'Saved in this browser. Changes go to your account when the server can be reached.'
          : 'Linked to an account. Sign in to save changes to it.',
      );
    }
    if (link.user !== user) {
      return say(
        'other',
        'Linked to a different account. Nothing is uploaded while you are signed in as you are.',
      );
    }
    if (this.store.failed()) {
      return say('failed', 'Not saving to your account while this browser cannot store changes.');
    }
    const problem = this.problems()[vehicleId];
    if (problem) return say('failed', problem.message);
    if (this.offline()) {
      return say(
        'offline',
        'The server cannot be reached. Changes are kept here and sent to your account later.',
      );
    }
    const vehicle = this.store.vehicles().find(({ id }) => id === vehicleId);
    return !vehicle || link.base === null || hashOf(vehicle) !== link.base
      ? say('waiting', 'Waiting to save to your account.')
      : say('saved', 'Saved to your account.');
  }

  /**
   * Whose account the vehicle is linked to, if any: deleting it here deletes it from that account,
   * for the signed-in user ('you') or when they next sign in here ('other').
   */
  linkOwner(vehicleId: string): 'you' | 'other' | null {
    const link = this.state().links[vehicleId];
    return !link ? null : link.user === this.userId() ? 'you' : 'other';
  }

  /** Brings everything up to date. Never rejects. */
  refresh(): Promise<void> {
    return this.exclusive(() => this.pass());
  }

  /** Saves a vehicle of this browser to the signed-in user's account, from now on. */
  link(vehicleId: string): Promise<void> {
    return this.asUser(async (user) => {
      if (this.stored().links[vehicleId]) return;
      if (!this.store.vehicles().some(({ id }) => id === vehicleId)) return;
      const { [vehicleId]: _, ...unlinked } = this.stored().unlinked;
      this.write({ ...this.stored(), unlinked });
      if (!this.setLink(vehicleId, { user, revision: null, base: null, sent: null })) {
        throw new AccountError(
          'This browser could not record that, so the vehicle was not linked.',
        );
      }
      await this.pass();
    });
  }

  /** Stops saving a vehicle to the account. Both copies stay as they are. */
  unlink(vehicleId: string): Promise<void> {
    return this.exclusive(async () => {
      const user = this.stored().links[vehicleId]?.user;
      this.forget(vehicleId);
      // So that deleting it here later does not bring it back from the account.
      if (user)
        this.write({
          ...this.stored(),
          unlinked: { ...this.stored().unlinked, [vehicleId]: user },
        });
      await this.pass();
    });
  }

  /** Forgets what is linked to `user`, after their account data was deleted. */
  forgetUser(user: string): void {
    const state = this.stored();
    this.write({
      links: Object.fromEntries(
        Object.entries(state.links).filter(([, link]) => link.user !== user),
      ),
      notices: state.notices.filter((notice) => notice.user !== user),
      unlinked: Object.fromEntries(
        Object.entries(state.unlinked).filter(([, who]) => who !== user),
      ),
    });
    this.problems.set({});
  }

  dismiss(noticeId: string): void {
    const state = this.stored();
    this.write({ ...state, notices: state.notices.filter(({ id }) => id !== noticeId) });
  }

  /** Runs `task` while no pass or other action does, in this tab or another. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const locked = async (): Promise<T> => {
      const locks = this.window.navigator?.locks;
      return locks ? ((await locks.request(LOCK, task)) as T) : task();
    };
    const result = this.queue.then(locked);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /**
   * `exclusive`, for what the signed-in user asked: refused if someone else is signed in by then.
   */
  private asUser(task: (user: string) => Promise<void>): Promise<void> {
    const user = this.userId();
    return this.exclusive(async () => {
      if (!user || user !== this.userId()) {
        throw new AccountError('You are no longer signed in as before. Nothing was changed.');
      }
      await task(user);
    });
  }

  /** Has a pass run within `delay`. A later request never puts off an earlier one. */
  private soon(delay: number): void {
    const due = Math.max(Date.now() + delay, this.notBefore);
    if (this.destroyed || due >= this.due) return;
    clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => {
      this.due = Infinity;
      void this.refresh().catch(() => undefined);
    }, due - Date.now());
  }

  private holdOff(delay: number): void {
    this.notBefore = Date.now() + delay;
    clearTimeout(this.timer);
    this.due = Infinity;
  }

  private async pass(): Promise<void> {
    if (!this.available) return;
    let next = VEHICLE_CHECK_MS;
    try {
      const user = this.userId();
      if (!user) {
        // Offline at start leaves nobody known: ask again while there is something to save.
        if (this.session.status() === 'unknown' && Object.keys(this.stored().links).length) {
          await this.session.refresh();
        }
        return;
      }
      // Storage that failed could forget what was brought in, and then send what is older over it.
      if (this.store.failed()) return;
      this.state.set(readState(this.window));
      const listing = await this.list(user);
      this.offline.set(false);
      this.check(user);
      this.dropOthers(user);
      await this.reconcileAll(user, listing);
    } catch (error) {
      if (error instanceof Halt) {
        this.offline.set(error.offline);
        next = error.retryMs;
        if (error.limited) this.holdOff(error.retryMs);
      } else {
        console.error(error);
      }
    } finally {
      this.soon(next);
    }
  }

  /**
   * Vehicles brought in from another user's account, with nothing of theirs unsent, are not shown
   * to this user. They are still in that account and come back when that user signs in.
   */
  private dropOthers(user: string): void {
    const gone: string[] = [];
    for (const [id, link] of Object.entries(this.stored().links)) {
      const vehicle = this.store.vehicles().find((v) => v.id === id);
      if (link.user !== user && vehicle && link.base !== null && hashOf(vehicle) === link.base) {
        gone.push(id);
        this.forget(id);
      }
    }
    if (gone.length) this.store.discard(gone);
  }

  private async list(user: string): Promise<Listing> {
    const response = await this.send(user, PATH);
    if (!response.ok) throw halt(response);
    const body = (await response.json().catch(() => null)) as { vehicles?: unknown } | null;
    if (!Array.isArray(body?.vehicles)) throw new Halt(true);
    const known = new Map<string, Remote>();
    const unreadable = new Set<string>();
    for (const entry of body.vehicles as {
      id?: unknown;
      vehicle?: unknown;
      revision?: unknown;
    }[]) {
      if (typeof entry?.id !== 'string' || typeof entry.revision !== 'string') continue;
      try {
        const vehicle = parseVehicle(entry.vehicle);
        if (vehicle.id !== entry.id) throw new Error('Not the vehicle');
        known.set(entry.id, { vehicle, revision: entry.revision, hash: hashOf(vehicle) });
      } catch {
        unreadable.add(entry.id);
      }
    }
    return { known, unreadable };
  }

  private async reconcileAll(user: string, { known, unreadable }: Listing): Promise<void> {
    const mine = (id: string) => this.store.vehicles().find((vehicle) => vehicle.id === id);
    const settled = new Set<string>();
    for (const [id, link] of Object.entries(this.stored().links)) {
      settled.add(id);
      if (link.user !== user) continue;
      try {
        const vehicle = mine(id);
        if (unreadable.has(id)) {
          this.problem(id, {
            message:
              'The copy in your account cannot be read by this version of the app. Nothing was ' +
              'changed. Update the app and try again.',
          });
        } else if (vehicle) {
          await this.reconcile(user, vehicle, link, known.get(id));
        } else {
          await this.deleteRemote(user, id, link, known.get(id));
        }
      } catch (error) {
        if (error instanceof Halt) throw error;
        // One vehicle's trouble must not stop the others.
        this.problem(id, { message: 'This vehicle could not be saved to your account.' });
      }
    }

    // Account vehicles come to this browser by themselves. One the user unlinked stays as it is.
    for (const [id, remote] of known) {
      this.check(user);
      // One deleted just now is gone, or comes back with the next pass.
      const stored = this.stored();
      if (settled.has(id) || mine(id) || stored.links[id] || stored.unlinked[id] === user) continue;
      if (!this.setLink(id, { user, revision: remote.revision, base: remote.hash, sent: null })) {
        continue;
      }
      this.store.upsert(remote.vehicle);
      if (this.store.failed()) {
        this.forget(id);
        return;
      }
    }
    // A traveler who has not chosen gets the account's vehicle that goes furthest.
    const furthest = [...known.values()]
      .filter(({ vehicle }) => !!mine(vehicle.id))
      .sort((a, b) => vehicleRangeMeters(b.vehicle) - vehicleRangeMeters(a.vehicle))[0];
    if (furthest) this.store.selectDefault(furthest.vehicle.id);
  }

  /** Brings one linked vehicle and the account's copy together. */
  private async reconcile(
    user: string,
    vehicle: Vehicle,
    link: VehicleLink,
    theirs: Remote | undefined,
  ): Promise<void> {
    this.check(user);
    const hash = hashOf(vehicle);
    const id = vehicle.id;
    if (!theirs) {
      if (link.revision === null) return this.save(user, vehicle, link, hash);
      return this.removed(user, vehicle);
    }
    const inStep: VehicleLink = { user, revision: theirs.revision, base: theirs.hash, sent: null };
    if (theirs.revision === link.revision) {
      if (hash !== link.base) return this.save(user, vehicle, link, hash);
      return this.clearProblem(id);
    }
    if (theirs.hash === hash) {
      this.updateLink(id, inStep);
      return this.clearProblem(id);
    }
    // What this browser sent, whose answer never arrived.
    if (theirs.hash === link.sent) {
      return this.save(
        user,
        vehicle,
        { ...link, revision: theirs.revision, base: theirs.hash },
        hash,
      );
    }
    if (hash === link.base) {
      // Not changed here: take the account's.
      if (this.updateLink(id, inStep)) this.store.upsert(theirs.vehicle);
      return this.clearProblem(id);
    }
    // Changed here and elsewhere: the account's becomes the vehicle, and this one a copy of its
    // own.
    const copy: Vehicle = {
      ...vehicle,
      id: createId(),
      name: labelled(vehicle.name, 'this device'),
    };
    this.store.upsert(theirs.vehicle);
    this.store.upsert(copy);
    if (this.updateLink(id, inStep)) {
      this.setLink(copy.id, { user, revision: null, base: null, sent: null });
    }
    this.clearProblem(id);
    this.note(
      user,
      `${quoted(vehicle.name)} was changed both here and elsewhere, so both versions are kept. ` +
        `The one from this device is now ${quoted(copy.name)}; ${quoted(theirs.vehicle.name)} ` +
        `holds the account's.`,
    );
    this.soon(0);
  }

  private async save(
    user: string,
    vehicle: Vehicle,
    link: VehicleLink,
    hash: string,
  ): Promise<void> {
    const id = vehicle.id;
    if (this.problems()[id]?.refused === hash) return;
    this.check(user);
    // Recorded before sending, to recognize it should the answer be lost.
    if (!this.updateLink(id, { ...link, sent: hash })) return;
    let response: Response;
    try {
      response = await this.send(user, `${PATH}/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: `{"vehicle":${canonical(vehicle)},"revision":${JSON.stringify(link.revision)}}`,
      });
    } catch (error) {
      // Turned away by sign-in, so it did not arrive.
      if (error instanceof Halt && !error.offline) this.updateLink(id, link);
      throw error;
    }
    // Refused, so nothing was stored. A gateway's error does not say.
    if (!response.ok && (response.status < 500 || response.status === 507)) {
      this.updateLink(id, link);
    }
    if (response.ok) {
      const { revision } = (await response.json().catch(() => ({}))) as { revision?: unknown };
      if (typeof revision !== 'string') throw new Halt(true);
      this.updateLink(id, { user, revision, base: hash, sent: null });
      return this.clearProblem(id);
    }
    if (response.status === 404 && link.revision !== null) return this.removed(user, vehicle);
    // Changed since the list was read: the next pass looks at what is there now.
    if (response.status === 409) return this.soon(VEHICLE_SAVE_DELAY_MS);
    if (response.status === 429) throw halt(response);
    this.problem(id, {
      message: await refusal(response),
      // Only a change to the vehicle can help these.
      ...(response.status === 400 || response.status === 413 ? { refused: hash } : {}),
    });
  }

  /**
   * A vehicle deleted here is deleted from the account, unless that changed elsewhere meanwhile.
   */
  private async deleteRemote(
    user: string,
    id: string,
    link: VehicleLink,
    theirs: Remote | undefined,
  ): Promise<void> {
    // Not there, or never known to be: nothing of this browser's is in the account to delete.
    if (!theirs || (link.revision === null && theirs.hash !== link.sent)) return this.forget(id);
    const revision = link.revision ?? theirs.revision;
    const response = await this.send(
      user,
      `${PATH}/${encodeURIComponent(id)}?revision=${encodeURIComponent(revision)}`,
      { method: 'DELETE' },
    );
    if (response.ok || response.status === 404) return this.forget(id);
    if (response.status === 409) {
      // Changed elsewhere since: it is not deleted, and comes back here as an account vehicle.
      this.forget(id);
      this.note(
        user,
        `${quoted(theirs.vehicle.name)} was deleted here but changed on another device, so it ` +
          'was kept in your account.',
      );
      return this.soon(0);
    }
    if (response.status === 429) throw halt(response);
    this.problem(id, { message: await refusal(response) });
  }

  private removed(user: string, vehicle: Vehicle): void {
    if (!this.linkedTo(vehicle.id, user)) return;
    this.forget(vehicle.id);
    this.note(
      user,
      `${quoted(vehicle.name)} was removed from your account elsewhere. The copy in this browser ` +
        'is kept and no longer saved to your account.',
    );
  }

  /** Nothing is read or written for a user who is no longer the one signed in. */
  private check(user: string): void {
    if (this.userId() !== user) throw new Halt(false, 0);
  }

  /** A request as `user`, which the server refuses if someone else is signed in by now. */
  private async send(user: string, path: string, init: RequestInit = {}): Promise<Response> {
    this.check(user);
    let response: Response;
    try {
      response = await this.session.fetch(path, {
        ...init,
        headers: { ...init.headers, [USER_HEADER]: user },
      });
    } catch (error) {
      // An ended session is shown by the account bar.
      throw new Halt(!(error instanceof SignInRequiredError));
    }
    if (!response.ok) {
      const code = await errorCode(response);
      if (code === 'user-changed' || code === 'signed-out') {
        await this.session.refresh();
        throw new Halt(false, VEHICLE_SAVE_DELAY_MS);
      }
    }
    return response;
  }

  private forget(vehicleId: string): void {
    const state = this.stored();
    const { [vehicleId]: _, ...links } = state.links;
    this.write({ ...state, links });
    this.clearProblem(vehicleId);
  }

  private stored(): VehicleAccountState {
    return readState(this.window);
  }

  private write(state: VehicleAccountState): boolean {
    try {
      this.window.localStorage.setItem(VEHICLE_ACCOUNT_KEY, JSON.stringify(state));
    } catch {
      return false;
    }
    this.state.set(state);
    return true;
  }

  private setLink(vehicleId: string, link: VehicleLink): boolean {
    const state = this.stored();
    return this.write({ ...state, links: { ...state.links, [vehicleId]: link } });
  }

  private linkedTo(vehicleId: string, user: string): boolean {
    return this.stored().links[vehicleId]?.user === user;
  }

  /** `setLink` for a link that is there already: one removed meanwhile stays removed. */
  private updateLink(vehicleId: string, link: VehicleLink): boolean {
    return this.linkedTo(vehicleId, link.user) && this.setLink(vehicleId, link);
  }

  private note(user: string, text: string): void {
    const state = this.stored();
    const notice: AccountNotice = { id: createId(), user, text };
    this.write({ ...state, notices: [...state.notices, notice] });
  }

  private problem(vehicleId: string, problem: Problem): void {
    this.problems.update((all) => ({ ...all, [vehicleId]: problem }));
  }

  private clearProblem(vehicleId: string): void {
    this.problems.update(({ [vehicleId]: _, ...rest }) => rest);
  }
}

async function errorCode(response: Response): Promise<unknown> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: { code?: unknown } } | null;
  return body?.error?.code;
}

/** For an answer that says to try again later. */
function halt(response: Response): Halt {
  const limited = response.status === 429;
  const seconds = Number(response.headers.get('Retry-After'));
  return new Halt(!limited, seconds > 0 ? seconds * 1000 : VEHICLE_CHECK_MS, limited);
}

async function refusal(response: Response): Promise<string> {
  const code = await errorCode(response);
  if (code === 'account-full')
    return 'Your account is full. Remove a trip or vehicle to make room.';
  if (code === 'storage-full')
    return 'The server is full, so this could not be saved to your account.';
  return `The server did not accept the request (${response.status}).`;
}
