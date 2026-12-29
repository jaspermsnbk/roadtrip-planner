import {
  DOCUMENT,
  DestroyRef,
  Injector,
  Service,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { TRIP_LIMITS, createId, parseTrip, type Trip } from '@roadtrip/core';
import { CoEditing } from '../coediting/co-editing';
import { describeProblem } from '../trips/messages';
import { StorageError } from '../trips/trip-storage';
import { TripStore, type TripSummary } from '../trips/trip-store';
import { AccountVehicles } from '../vehicles/account-vehicles';
import {
  ACCOUNT_KEY,
  AccountError,
  contentHash,
  readAccountState,
  writeAccountState,
  type AccountNotice,
  type AccountState,
  type TripLink,
} from './account-links';
import { Session, SignInRequiredError } from './session';

/** Edits are gathered this long before being sent: the server takes 20 writes a minute. */
export const SAVE_DELAY_MS = 5_000;
export const CHECK_MS = 60_000;
/** Trip bodies fetched in one pass. */
const PULL_PER_PASS = 20;
/** Longer than `Session.fetch` allows by itself: a large trip on a slow connection needs it. */
const TRANSFER_MS = 60_000;
const LOCK = 'roadtrip:account-sync';
const ACCOUNT_PATH = '/api/account';
const PATH = `${ACCOUNT_PATH}/trips`;
const USER_HEADER = 'X-Roadtrip-User';

/** A trip in the signed-in user's account. */
export interface AccountTrip {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: string;
  readonly stopCount: number;
  readonly revision: string;
}

/** Storage the account's trips take, and the most they may. */
export interface AccountUsage {
  readonly usedBytes: number;
  readonly maxBytes: number;
}

interface Listing {
  readonly user: string;
  readonly trips: readonly AccountTrip[];
  /** Null from a server that does not say. */
  readonly usage: AccountUsage | null;
}

/**
 * `other`: saved to another account. `signed-out`: nobody to save it for now. `waiting`: has
 * changes to send. `conflict`: a shared trip whose account copy differs, for the user to settle.
 */
export type SaveState =
  'none' | 'other' | 'signed-out' | 'saved' | 'waiting' | 'offline' | 'conflict' | 'failed';

export interface TripSaveStatus {
  readonly state: SaveState;
  /** Fit to show the user. */
  readonly message: string;
  /** The trip is kept here because the account has no room: the account page says what to remove. */
  readonly full?: boolean;
}

interface Problem {
  readonly state: 'conflict' | 'failed';
  readonly message: string;
  /** The account's storage limit was reached. */
  readonly full?: boolean;
  /** Set when sending the same content again cannot work. */
  readonly refused?: string;
}

/** Ends a pass: nothing more can be done until something changes. */
class Halt extends Error {
  constructor(
    readonly offline: boolean,
    readonly retryMs = CHECK_MS,
    /** The server asked for this long a pause. */
    readonly limited = false,
  ) {
    super('account sync halted');
  }
}

const canonical = (trip: Trip) => JSON.stringify(parseTrip(trip));
const hashOf = (trip: Trip) => contentHash(canonical(trip));
const quoted = (name: string) => `“${name}”`;

/**
 * Keeps the trips of a signed-in user in step with their account (T35, T42). Trips created while
 * signed in are saved to it, and the account's trips are brought to this browser. The browser's copy
 * is the one worked on; this sends its changes, brings in those made on other devices, and when both
 * changed keeps both. Trips that were here before the user signed in are sent only after they say
 * so. One pass runs at a time, across tabs.
 */
@Service()
export class AccountSync {
  private readonly session = inject(Session);
  private readonly window = inject(DOCUMENT).defaultView!;
  private readonly injector = inject(Injector);
  /** Off without a server that can know the user. */
  readonly available = !!this.session.server;
  private readonly store: TripStore = inject(TripStore);
  private readonly coEditing = this.available ? this.injector.get(CoEditing) : null;

  private readonly state = signal<AccountState>(readAccountState(this.window));
  private readonly problems = signal<Readonly<Record<string, Problem>>>({});
  private readonly offline = signal(false);
  private readonly listing = signal<Listing | null>(null);
  private readonly userId = computed(() => this.session.user()?.id ?? null);
  /** Ids of the trips here when last looked at: one not among them is new. Null before they load. */
  private known: ReadonlySet<string> | null = null;
  /** Those of them with nothing in them: the first trip of a new browser, until it is used. */
  private empty: ReadonlySet<string> = new Set();
  /** Trips made before the signed-in user was known. */
  private readonly waiting = new Set<string>();
  /** `user:trip` of account trips that could not be brought in, not tried again until a reload. */
  private readonly failedPulls = new Set<string>();
  private readonly loaded = signal(false);

  /** The signed-in user's account, or null while it is not known. */
  readonly trips = computed(() => {
    const listing = this.listing();
    return listing && listing.user === this.userId() ? listing.trips : null;
  });
  /** Null while not known. */
  readonly usage = computed(() => {
    const listing = this.listing();
    return listing && listing.user === this.userId() ? listing.usage : null;
  });
  /** Account trips that are not saved in this browser. */
  readonly elsewhere = computed(() => {
    const here = new Set(this.store.trips().map(({ id }) => id));
    return (this.trips() ?? []).filter(({ id }) => !here.has(id));
  });
  /** Local trips never saved to any account, with some in them. */
  private readonly unlinked = computed(() => {
    const { links } = this.state();
    return this.store
      .trips()
      .filter(({ id, stopCount }) => !links[id] && stopCount > 0 && !this.coEditing?.roleIn(id));
  });
  /** Local trips to ask the user about before sending them to the signed-in user's account. */
  readonly toAsk = computed(() => {
    const user = this.userId();
    const { declined } = this.state();
    return user ? this.unlinked().filter(({ id }) => declined[id] !== user) : [];
  });
  /** Local trips that the signed-in user chose not to send. */
  readonly declined = computed(() => {
    const user = this.userId();
    const { declined } = this.state();
    return user ? this.unlinked().filter(({ id }) => declined[id] === user) : [];
  });
  readonly notices = computed(() =>
    this.state().notices.filter(({ user }) => user === this.userId()),
  );
  private readonly openHash = computed(() => {
    const trip = this.store.trip();
    if (!trip) return null;
    try {
      return { id: trip.id, hash: hashOf(trip) };
    } catch {
      return null;
    }
  });

  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private due = Infinity;
  private destroyed = false;
  /** No pass is scheduled before this: the server's `Retry-After`. */
  private notBefore = 0;

  constructor() {
    if (!this.available) return;
    void this.store.ready.then(() => this.loaded.set(true));
    const document = this.window.document;
    const now = () => {
      if (document.visibilityState !== 'hidden') this.soon(0);
    };
    // Linking, saving or dismissing in another tab.
    const reload = ({ key }: StorageEvent) => {
      if (key === ACCOUNT_KEY) this.state.set(readAccountState(this.window));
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
    // A trip made while signed in is saved to the account without being asked about.
    effect(() => {
      if (!this.loaded()) return;
      const trips = this.store.trips();
      this.userId();
      this.session.status();
      untracked(() => this.adopt(trips));
    });
    // Every edit, rename and new trip.
    effect(() => {
      this.store.trip();
      this.store.trips();
      untracked(() => this.soon(SAVE_DELAY_MS));
    });
  }

  /** Where a trip saved in this browser stands. */
  status(tripId: string): TripSaveStatus {
    const link = this.state().links[tripId];
    const say = (state: SaveState, message: string) => ({ state, message });
    if (!this.available || !link) return say('none', '');
    const user = this.userId();
    if (!user) {
      return say(
        'signed-out',
        this.session.status() === 'unknown'
          ? 'Saved in this browser. Changes go to your account when the server can be reached.'
          : 'Saved to an account. Sign in to save changes to it.',
      );
    }
    if (link.user !== user) {
      return say(
        'other',
        'Saved to a different account. Nothing is uploaded while you are signed in as you are.',
      );
    }
    if (this.store.unsaved()) {
      return say('failed', 'Not saving to your account while this browser cannot store changes.');
    }
    const problem = this.problems()[tripId];
    if (problem) {
      return {
        state: problem.state,
        message: problem.message,
        ...(problem.full && { full: true }),
      };
    }
    if (this.offline()) {
      return say(
        'offline',
        'The server cannot be reached. Changes are kept here and sent to your account later.',
      );
    }
    const open = this.openHash();
    // Only the open trip's contents are at hand. Every edit stamps `updatedAt`.
    const changed =
      open?.id === tripId
        ? open.hash !== link.base
        : this.store.trips().some(({ id, updatedAt }) => id === tripId && updatedAt !== link.at);
    return link.base === null || changed
      ? say('waiting', 'Waiting to save to your account.')
      : say('saved', 'Saved to your account.');
  }

  /** True when the trip is in the signed-in user's account, as far as this browser knows. */
  canRemove(tripId: string): boolean {
    const link = this.state().links[tripId];
    return !!link && link.user === this.userId() && link.revision !== null;
  }

  /**
   * The revision of the account's copy of a trip as it is shown now, for a dialog to remember:
   * `removeFromAccount` then removes that version or none.
   */
  revisionOf(tripId: string): string | undefined {
    const link = this.state().links[tripId];
    if (link && this.store.trips().some(({ id }) => id === tripId)) {
      return link.user === this.userId() ? (link.revision ?? undefined) : undefined;
    }
    return this.trips()?.find(({ id }) => id === tripId)?.revision;
  }

  /** True when the browser holds changes the account has not had. */
  async hasUnsent(tripId: string): Promise<boolean> {
    const link = this.state().links[tripId];
    if (!link) return false;
    const trip = await this.store.readTrip(tripId);
    return !!trip && hashOf(trip) !== link.base;
  }

  /** Brings everything up to date. Never rejects. */
  refresh(): Promise<void> {
    return this.exclusive(() => this.pass());
  }

  /**
   * Saves the local trips that `toAsk` lists to the signed-in user's account, from now on, and with
   * `again` those they declined before.
   */
  upload(again = false): Promise<void> {
    return this.asUser(async (user) => {
      const chosen = [...this.toAsk(), ...(again ? this.declined() : [])];
      const state = this.stored();
      const links = { ...state.links };
      const declined = { ...state.declined };
      for (const { id } of chosen) {
        if (!links[id]) links[id] = { user, revision: null, base: null, at: null, sent: null };
        delete declined[id];
      }
      if (!this.write({ ...state, links, declined })) {
        throw new AccountError('This browser could not record that, so nothing was sent.');
      }
      await this.pass();
    });
  }

  /** Leaves the trips that `toAsk` lists in this browser, and asks again only about new ones. */
  decline(): void {
    const user = this.userId();
    if (!user) return;
    const state = this.stored();
    const declined = { ...state.declined };
    for (const { id } of this.toAsk()) declined[id] = user;
    this.write({ ...state, declined });
  }

  /**
   * Removes a trip from the account, and with it the link. The copy in this browser stays. `seen`
   * is the revision the user was looking at when asking (`revisionOf`): if the account's copy has
   * changed since, on another device or by being brought in here, it is refused.
   */
  removeFromAccount(tripId: string, seen = this.revisionOf(tripId)): Promise<void> {
    const user = this.userId();
    return this.exclusive(async () => {
      const link = this.stored().links[tripId];
      const mine = link?.user === user;
      const here = this.store.trips().some(({ id }) => id === tripId);
      if (!user || user !== this.userId() || (link && here && !mine) || !seen) {
        throw new AccountError('Sign in to the account that holds this trip to remove it.');
      }
      const response = await this.act(
        user,
        `${PATH}/${encodeURIComponent(tripId)}?revision=${encodeURIComponent(seen)}`,
        { method: 'DELETE' },
      );
      if (response.status === 409) {
        this.soon(0);
        throw new AccountError(
          'The copy in your account has changed, perhaps on another device, so nothing was ' +
            'removed or deleted. Check what is there now and try again.',
        );
      }
      // Already gone counts as removed.
      if (!response.ok && response.status !== 404) throw await refusal(response);
      if (mine) this.forget(tripId);
      this.listing.update(
        (listing) =>
          listing && { ...listing, trips: listing.trips.filter(({ id }) => id !== tripId) },
      );
    });
  }

  /** All the account's trips, as a file that can be imported. */
  async download(): Promise<string> {
    const user = this.userId();
    if (!user) throw new AccountError('Sign in to download your trips.');
    const response = await this.act(user, `${ACCOUNT_PATH}/export`);
    if (!response.ok) throw await refusal(response);
    const content = await response.text().catch(() => null);
    if (content === null) throw new AccountError('The download was cut off. Try again.');
    return content;
  }

  /**
   * Deletes everything the server holds for `user`. Trips in this browser stay, no longer linked.
   * `user` is whose data was asked to be deleted: refused unless they are the one signed in.
   */
  removeAll(user: string): Promise<void> {
    return this.exclusive(async () => {
      if (user !== this.userId()) {
        throw new AccountError('You are no longer signed in as before. Nothing was changed.');
      }
      let response: Response;
      try {
        response = await this.send(user, ACCOUNT_PATH, { method: 'DELETE' });
      } catch (error) {
        if (!(error instanceof Halt)) throw error;
        throw new AccountError(
          error.offline
            ? // The request may have got there: only the answer says.
              'Your account could not be reached, so it is not known whether anything was ' +
                'deleted. Check the list and try again.'
            : 'You are no longer signed in as before. Nothing was changed.',
        );
      }
      if (!response.ok) throw await refusal(response);
      const state = this.stored();
      const mine = Object.entries(state.links).filter(([, link]) => link.user === user);
      this.write({
        ...state,
        links: Object.fromEntries(
          Object.entries(state.links).filter(([, link]) => link.user !== user),
        ),
        notices: state.notices.filter((notice) => notice.user !== user),
        // Not offered again at once: they were in the account that was just emptied.
        declined: { ...state.declined, ...Object.fromEntries(mine.map(([id]) => [id, user])) },
        off: Object.fromEntries(Object.entries(state.off).filter(([, who]) => who !== user)),
      });
      this.problems.set({});
      this.injector.get(AccountVehicles).forgetUser(user);
      this.listing.update(
        (listing) =>
          listing && {
            ...listing,
            trips: [],
            usage: listing.usage && { ...listing.usage, usedBytes: 0 },
          },
      );
    });
  }

  /** Saves an account trip in this browser, linked, and opens it. For one removed from here. */
  addToDevice(tripId: string): Promise<void> {
    return this.asUser(async (user) => {
      if (this.store.trips().some(({ id }) => id === tripId)) return;
      if (this.coEditing!.roleIn(tripId) === 'owner') {
        throw new AccountError(
          'This browser still shares a deleted copy of this trip. Stop sharing it first.',
        );
      }
      const response = await this.act(user, `${PATH}/${encodeURIComponent(tripId)}`);
      if (response.status === 404)
        throw new AccountError('That trip is no longer in your account.');
      if (!response.ok) throw await refusal(response);
      const { trip, revision } = await answered(response, tripId);
      const base = hashOf(trip);
      // A link first: should the tab close in between, it is dropped or matches.
      this.setLink(tripId, { user, revision, base, at: trip.updatedAt, sent: null });
      try {
        await this.store.addAccountTrip(trip);
      } catch (error) {
        this.forget(tripId);
        throw error;
      }
      this.clearOff(tripId);
    });
  }

  /** Settles a `conflict`: the account's version becomes a trip of its own, and this one is sent. */
  keepBoth(tripId: string): Promise<void> {
    return this.asUser(async (user) => {
      if (this.stored().links[tripId]?.user !== user) return;
      const response = await this.act(user, `${PATH}/${encodeURIComponent(tripId)}`);
      if (!response.ok) throw await refusal(response);
      const { trip, revision } = await answered(response, tripId);
      const copy = { ...trip, id: createId(), name: labelled(trip.name, 'from account') };
      const open = this.store.trip()?.id;
      await this.store.addAccountTrip(copy);
      if (open) await this.store.openTrip(open);
      // The account's version is safe here, so this one may replace it. Unless unlinked meanwhile.
      const theirs = { user, revision, base: hashOf(trip), at: trip.updatedAt, sent: null };
      if (this.updateLink(tripId, theirs)) {
        this.setLink(copy.id, { user, revision: null, base: null, at: null, sent: null });
      }
      this.clearProblem(tripId);
      this.note(user, `Kept both versions. The account's is now ${quoted(copy.name)}.`);
      await this.pass();
    });
  }

  dismiss(noticeId: string): void {
    const state = this.stored();
    this.write({ ...state, notices: state.notices.filter(({ id }) => id !== noticeId) });
  }

  /**
   * Deletes a trip from this browser with `remove`, and forgets its link. If the account still has
   * the trip, it is not brought back here until the user adds it again.
   */
  delete<T>(tripId: string, remove: () => Promise<T>): Promise<T> {
    const run = async () => {
      const result = await remove();
      const { [tripId]: link } = this.stored().links;
      this.forget(tripId, link?.user);
      return result;
    };
    // A trip that was never linked need not wait for a pass, which a slow network can hold up.
    return this.stored().links[tripId] ? this.exclusive(run) : run();
  }

  /**
   * Drops what is remembered about a trip that is deleted or no longer saved. `off` is whose account
   * keeps a trip that was removed from this device only.
   */
  private forget(tripId: string, off?: string): void {
    const state = this.stored();
    const { [tripId]: _, ...links } = state.links;
    const { [tripId]: __, ...declined } = state.declined;
    this.write({
      ...state,
      links,
      declined,
      off: off ? { ...state.off, [tripId]: off } : state.off,
    });
    this.clearProblem(tripId);
  }

  private clearOff(tripId: string): void {
    const state = this.stored();
    const { [tripId]: _, ...off } = state.off;
    this.write({ ...state, off });
  }

  /** A trip that is no longer saved to the account but stays here: not asked about again. */
  private keepLocal(tripId: string, user: string): void {
    this.forget(tripId);
    const state = this.stored();
    this.write({ ...state, declined: { ...state.declined, [tripId]: user } });
  }

  /**
   * Saves what was made while signed in: new trips, and trips that were empty and are being filled.
   * Trips that were here before, with stops, are asked about instead.
   */
  private adopt(trips: readonly TripSummary[]): void {
    const { known, empty } = this;
    this.known = new Set(trips.map(({ id }) => id));
    this.empty = new Set(trips.filter(({ stopCount }) => stopCount === 0).map(({ id }) => id));
    const user = this.userId();
    const fresh = (id: string, stopCount: number) =>
      (!!known && !known.has(id)) || (stopCount > 0 && empty.has(id));
    if (!user) {
      // Who is signed in is not known yet, or the server cannot be reached: what is made now is
      // saved once it is, not asked about.
      if (this.session.status() === 'unknown') {
        for (const { id, stopCount } of trips) if (fresh(id, stopCount)) this.waiting.add(id);
      } else {
        // Signed out for good: whoever signs in next did not make these.
        this.waiting.clear();
      }
      return;
    }
    const state = this.stored();
    let links = state.links;
    for (const { id, stopCount } of trips) {
      // Joined from a share link or room: they keep their own access.
      if (links[id] || this.coEditing?.roleIn(id)) continue;
      if (!fresh(id, stopCount) && !this.waiting.has(id)) continue;
      links = { ...links, [id]: { user, revision: null, base: null, at: null, sent: null } };
    }
    if (links === state.links) this.waiting.clear();
    else if (this.write({ ...state, links })) {
      this.waiting.clear();
      this.soon(0);
    }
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
   * `exclusive`, for what the signed-in user asked: refused if someone else is signed in by the
   * time it can run.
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

  /** Puts off whatever is scheduled, for a server that asks for a pause. */
  private holdOff(delay: number): void {
    this.notBefore = Date.now() + delay;
    clearTimeout(this.timer);
    this.due = Infinity;
  }

  private async pass(): Promise<void> {
    if (!this.available) return;
    let next = CHECK_MS;
    try {
      const user = this.userId();
      if (!user) {
        // Offline at start leaves nobody known: ask again while there is something to save.
        if (this.session.status() === 'unknown' && Object.keys(this.stored().links).length) {
          await this.session.refresh();
        }
        return;
      }
      await this.store.ready;
      if (this.store.error()) return;
      this.state.set(readAccountState(this.window));
      const trips = await this.list(user);
      this.offline.set(false);
      for (const tripId of Object.keys(this.stored().links)) {
        const remote = trips.find(({ id }) => id === tripId);
        try {
          await this.reconcile(user, tripId, remote);
        } catch (error) {
          if (error instanceof Halt) throw error;
          // One trip's trouble must not stop the others.
          this.problem(tripId, { state: 'failed', message: describeProblem(error) });
        }
      }
      // More at once only while it gets somewhere: trips that cannot be brought in wait a minute.
      const { added, more } = await this.pull(user, trips);
      if (more && added) next = 0;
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
   * Brings in the account's trips that this browser does not have, one at a time once the list is
   * known, so that a large account does not hold up what is already here. True when some are left
   * for the next pass.
   */
  private async pull(
    user: string,
    trips: readonly AccountTrip[],
  ): Promise<{ added: number; more: boolean }> {
    this.pruneOff(user, trips);
    let fetched = 0;
    let added = 0;
    for (const { id: tripId } of trips) {
      this.check(user);
      const state = this.stored();
      const here = this.store.trips().some(({ id }) => id === tripId);
      if (
        here ||
        state.links[tripId] ||
        state.off[tripId] === user ||
        this.failedPulls.has(`${user}:${tripId}`) ||
        this.store.isDeleted(tripId)
      ) {
        continue;
      }
      // A trip this browser still shares, deleted here: the sharing has to end first.
      if (this.coEditing!.roleIn(tripId) === 'owner') continue;
      // The rest on the next pass, so that what the user asks for need not wait for all of them.
      if (fetched++ >= PULL_PER_PASS) return { added, more: true };
      const failed = () => this.failedPulls.add(`${user}:${tripId}`);
      try {
        const response = await this.send(user, `${PATH}/${encodeURIComponent(tripId)}`);
        if (response.status === 404) {
          failed();
          continue;
        }
        if (!response.ok) throw halt(response);
        // A body that is cut off is tried again next pass; one that is not a trip never is.
        const body = await response.json().catch((error: unknown) => {
          if (error instanceof SyntaxError) return null;
          throw new Halt(true);
        });
        const { trip, revision } = checked(body, tripId);
        this.check(user);
        const base = hashOf(trip);
        // A link first: should the tab close in between, it is dropped or matches.
        // Not marked failed: the browser may only be short of room just now, and the next pass
        // can try again.
        if (!this.setLink(tripId, { user, revision, base, at: trip.updatedAt, sent: null })) {
          continue;
        }
        try {
          await this.store.addAccountTrip(trip, false);
          added++;
        } catch (error) {
          this.forget(tripId);
          throw error;
        }
      } catch (error) {
        // One trip that cannot be read must not keep the others out.
        if (error instanceof Halt || error instanceof StorageError) throw error;
        if (!(error instanceof Error)) throw error;
        failed();
        console.error(error);
      }
    }
    return { added, more: false };
  }

  /** Forgets trips removed from this device that the account no longer holds either. */
  private pruneOff(user: string, trips: readonly AccountTrip[]): void {
    const state = this.stored();
    const gone = Object.entries(state.off).filter(
      ([id, who]) => who === user && !trips.some((trip) => trip.id === id),
    );
    if (!gone.length) return;
    const off = { ...state.off };
    for (const [id] of gone) delete off[id];
    this.write({ ...state, off });
  }

  private async list(user: string): Promise<readonly AccountTrip[]> {
    const response = await this.send(user, PATH);
    if (!response.ok) throw halt(response);
    const body = (await response.json().catch(() => null)) as {
      trips?: unknown;
      usedBytes?: unknown;
      maxBytes?: unknown;
    } | null;
    if (!Array.isArray(body?.trips)) throw new Halt(true);
    const trips = body.trips as AccountTrip[];
    const { usedBytes, maxBytes } = body;
    const usage =
      typeof usedBytes === 'number' && typeof maxBytes === 'number'
        ? { usedBytes, maxBytes }
        : null;
    this.listing.set({ user, trips, usage });
    return trips;
  }

  /**
   * Brings one linked trip and the account's copy together. `remote` is what the list said of it.
   * `again` stops a second look after the account changed under a save.
   */
  private async reconcile(
    user: string,
    tripId: string,
    remote: { readonly revision: string } | undefined,
    again = true,
  ): Promise<void> {
    this.check(user);
    const link = this.stored().links[tripId];
    if (link?.user !== user) return;
    if (this.store.isDeleted(tripId)) return this.forget(tripId);
    // Storage that failed could forget what was brought in, and then send what is older over it.
    if (this.store.unsaved()) return;
    let trip: Trip | null;
    let content: string;
    try {
      trip = await this.store.readTrip(tripId);
      if (!trip) return;
      content = canonical(trip);
    } catch {
      return this.problem(tripId, {
        state: 'failed',
        message: 'This trip cannot be read, so it is not saved to your account.',
      });
    }
    const hash = contentHash(content);

    if (!remote && link.revision === null) {
      // Sent with no answer heard: it may have arrived and been deleted on another device since.
      // Sending it again would bring it back, so the user is asked to.
      if (link.sent !== null) return this.unconfirmed(user, tripId, trip.name);
      return this.save(user, tripId, link, content, hash, again);
    }
    if (remote && remote.revision === link.revision) {
      if (hash !== link.base) return this.save(user, tripId, link, content, hash, again);
      return this.clearProblem(tripId);
    }

    const response = await this.send(user, `${PATH}/${encodeURIComponent(tripId)}`);
    // Not listed and not there: gone. Listed a moment ago: the next pass sees.
    if (response.status === 404) {
      return remote ? undefined : this.removed(user, tripId, trip.name, hash !== link.base);
    }
    if (!response.ok) throw halt(response);
    let theirs: { trip: Trip; revision: string };
    try {
      theirs = await answered(response, tripId);
    } catch {
      return this.problem(tripId, {
        state: 'failed',
        message:
          'The copy in your account cannot be read by this version of the app. Nothing was ' +
          'changed. Update the app and try again.',
      });
    }
    this.check(user);
    // Unlinked in another tab meanwhile: without Web Locks, nothing holds that back.
    if (!this.linkedTo(tripId, user)) return;
    const { revision } = theirs;
    const remoteHash = hashOf(theirs.trip);
    const at = theirs.trip.updatedAt;
    const inStep: TripLink = { user, revision, base: remoteHash, at, sent: null };
    if (remoteHash === hash) {
      this.updateLink(tripId, inStep);
      return this.clearProblem(tripId);
    }
    // What this browser sent, whose answer never arrived.
    if (remoteHash === link.sent) {
      const known = { ...link, revision, base: remoteHash, at };
      return this.save(user, tripId, known, content, hash, again);
    }
    // Writing into a shared trip would change it for everyone. This clears by itself only if the
    // two come to hold exactly the same; after further edits it takes `keepBoth`.
    if (this.coEditing!.roleIn(tripId)) {
      return this.problem(tripId, {
        state: 'conflict',
        message:
          'The copy in your account differs from this shared trip. Changes are not saved to ' +
          'your account until you choose “Keep both versions” under Trips.',
      });
    }
    if (hash === link.base) {
      const replaced = await this.store.replaceTrip(
        theirs.trip,
        (current) => hashOf(current) === hash && this.linkedTo(tripId, user),
      );
      // Edited meanwhile: the next pass sees both changed.
      if (replaced) this.updateLink(tripId, inStep);
      return;
    }

    const copy = { id: createId(), name: labelled(trip.name, 'this device') };
    await this.store.forkTrip(theirs.trip, copy);
    if (this.updateLink(tripId, inStep)) {
      this.setLink(copy.id, { user, revision: null, base: null, at: null, sent: null });
    }
    this.clearProblem(tripId);
    this.note(
      user,
      `${quoted(trip.name)} was changed both here and elsewhere, so both versions are kept. ` +
        `The one from this device is now ${quoted(copy.name)}; ${quoted(theirs.trip.name)} ` +
        `holds the account's.`,
    );
    if (again) await this.reconcile(user, copy.id, undefined, false);
  }

  private async save(
    user: string,
    tripId: string,
    link: TripLink,
    content: string,
    hash: string,
    again: boolean,
  ): Promise<void> {
    const old = this.problems()[tripId];
    if (old?.refused === hash) return;
    this.check(user);
    // Recorded before sending, to recognize it should the answer be lost. Without a record,
    // nothing is sent.
    if (!this.updateLink(tripId, { ...link, sent: hash })) return;
    let response: Response;
    try {
      response = await this.send(user, `${PATH}/${encodeURIComponent(tripId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: `{"trip":${content},"revision":${JSON.stringify(link.revision)}}`,
      });
    } catch (error) {
      // Turned away by sign-in, so it did not arrive.
      if (error instanceof Halt && !error.offline) this.updateLink(tripId, link);
      throw error;
    }
    // Refused, so nothing was stored. A gateway's error does not say.
    if (!response.ok && (response.status < 500 || response.status === 507)) {
      this.updateLink(tripId, link);
    }
    if (response.ok) {
      const { revision } = (await response.json().catch(() => ({}))) as { revision?: unknown };
      if (typeof revision !== 'string') throw new Halt(true);
      const at = (JSON.parse(content) as Trip).updatedAt;
      this.updateLink(tripId, { user, revision, base: hash, at, sent: null });
      return this.clearProblem(tripId);
    }
    if (response.status === 404 && link.revision !== null) {
      const name = (JSON.parse(content) as Trip).name;
      return this.removed(user, tripId, name, true);
    }
    // Changed since the list was read: look at what is there now, once. Else the next pass does.
    if (response.status === 409) {
      return again ? this.reconcile(user, tripId, { revision: '' }, false) : undefined;
    }
    if (response.status === 429) throw halt(response);
    const { message } = await refusal(response);
    this.problem(tripId, {
      state: 'failed',
      message,
      ...(response.status === 507 && { full: true }),
      // Only a change to the trip can help these.
      ...([400, 413].includes(response.status) ? { refused: hash } : {}),
    });
  }

  private unconfirmed(user: string, tripId: string, name: string): void {
    if (!this.linkedTo(tripId, user)) return;
    this.keepLocal(tripId, user);
    this.note(
      user,
      `It is not known whether ${quoted(name)} reached your account, or was deleted there ` +
        'since, so it is no longer being saved. To send it, choose “Save to account” under Trips.',
    );
  }

  /** The account no longer has a trip: it was deleted there, on another device. */
  private async removed(
    user: string,
    tripId: string,
    name: string,
    unsent: boolean,
  ): Promise<void> {
    if (!this.linkedTo(tripId, user)) return;
    // A trip that is shared, or has changes the account never had, is not ours to drop.
    if (!unsent && !this.coEditing!.roleIn(tripId)) {
      await this.store.deleteTrip(tripId);
      this.forget(tripId);
      this.note(
        user,
        `${quoted(name)} was deleted from your account on another device, so it was removed here.`,
      );
      return;
    }
    this.keepLocal(tripId, user);
    this.note(
      user,
      `${quoted(name)} was removed from your account elsewhere. The copy in this browser is kept ` +
        'because ' +
        (unsent ? 'it has changes that were not saved' : 'it is shared') +
        ', and it is no longer saved to your account.',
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
        signal: AbortSignal.timeout(TRANSFER_MS),
        ...init,
        headers: { ...init.headers, [USER_HEADER]: user },
      });
    } catch (error) {
      // An ended session is shown by the account bar.
      throw new Halt(!(error instanceof SignInRequiredError));
    }
    const code = response.ok ? null : await errorCode(response);
    if (code === 'user-changed' || code === 'signed-out') {
      await this.session.refresh();
      throw new Halt(false, SAVE_DELAY_MS);
    }
    return response;
  }

  /** `send`, for something the user asked for. */
  private async act(user: string, path: string, init?: RequestInit): Promise<Response> {
    try {
      return await this.send(user, path, init);
    } catch (error) {
      if (!(error instanceof Halt)) throw error;
      throw new AccountError('Your account could not be reached. Nothing was changed.');
    }
  }

  private stored(): AccountState {
    return readAccountState(this.window);
  }

  private write(state: AccountState): boolean {
    if (!writeAccountState(this.window, state)) return false;
    this.state.set(state);
    return true;
  }

  private setLink(tripId: string, link: TripLink): boolean {
    const state = this.stored();
    return this.write({ ...state, links: { ...state.links, [tripId]: link } });
  }

  private linkedTo(tripId: string, user: string): boolean {
    return this.stored().links[tripId]?.user === user;
  }

  /**
   * `setLink` for a link that is there already, after having waited: one that was removed meanwhile
   * stays removed. False if nothing was written.
   */
  private updateLink(tripId: string, link: TripLink): boolean {
    return this.linkedTo(tripId, link.user) && this.setLink(tripId, link);
  }

  private note(user: string, text: string): void {
    const state = this.stored();
    const notice: AccountNotice = { id: createId(), user, text };
    this.write({ ...state, notices: [...state.notices, notice] });
  }

  private problem(tripId: string, problem: Problem): void {
    this.problems.update((all) => ({ ...all, [tripId]: problem }));
  }

  private clearProblem(tripId: string): void {
    this.problems.update(({ [tripId]: _, ...rest }) => rest);
  }
}

function labelled(name: string, from: string): string {
  const suffix = ` (${from})`;
  return name.slice(0, TRIP_LIMITS.name - suffix.length).trimEnd() + suffix;
}

/** The trip in an answer, checked like any from outside. Throws if it is not the one asked for. */
async function answered(response: Response, id: string): Promise<{ trip: Trip; revision: string }> {
  return checked(await response.json(), id);
}

function checked(answer: unknown, id: string): { trip: Trip; revision: string } {
  const body = (answer ?? {}) as { trip?: unknown; revision?: unknown };
  const trip = parseTrip(body.trip);
  if (trip.id !== id || typeof body.revision !== 'string') throw new Error('Not the trip');
  return { trip, revision: body.revision };
}

async function errorBody(response: Response): Promise<{ code?: unknown }> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: { code?: unknown } } | null;
  return body?.error ?? {};
}

async function errorCode(response: Response): Promise<unknown> {
  return (await errorBody(response)).code;
}

/** For an answer that says to try again later. */
function halt(response: Response): Halt {
  const limited = response.status === 429;
  return new Halt(!limited, retryAfter(response), limited);
}

function retryAfter(response: Response): number {
  const seconds = Number(response.headers.get('Retry-After'));
  return seconds > 0 ? seconds * 1000 : CHECK_MS;
}

async function refusal(response: Response): Promise<AccountError> {
  const code = await errorCode(response);
  if (response.status === 413) {
    return new AccountError(
      'This trip is too large to save to your account. Shorten notes or remove stops. It is ' +
        'still saved in this browser.',
    );
  }
  if (code === 'account-full') {
    return new AccountError('Your account is full. Remove a trip from it to make room.');
  }
  if (code === 'storage-full') {
    return new AccountError('The server is full, so this could not be saved to your account.');
  }
  if (response.status === 429) {
    return new AccountError('Too many requests. Wait a minute and try again.');
  }
  return new AccountError(`The server did not accept the request (${response.status}).`);
}
