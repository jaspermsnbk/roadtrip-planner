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
import { AccountError } from '../account/account-links';
import { AccountQueue } from '../account/account-queue';
import { Session, SignInRequiredError } from '../account/session';
import { VehicleStore, vehicleContent, type Garage, type VehicleLink } from './vehicle-store';

export const VEHICLE_SAVE_DELAY_MS = 2_000;
export const VEHICLE_CHECK_MS = 60_000;
const TIMEOUT_MS = 30_000;
const PATH = '/api/account/vehicles';
const USER_HEADER = 'X-Roadtrip-User';

/** A vehicle in the signed-in user's account. */
export interface AccountVehicle {
  readonly id: string;
  readonly revision: string;
  /** Null when this version of the app cannot read it. */
  readonly vehicle: Vehicle | null;
  readonly name: string;
}

export type VehicleSaveState =
  'none' | 'other' | 'signed-out' | 'saved' | 'waiting' | 'offline' | 'failed';

export interface VehicleSaveStatus {
  readonly state: VehicleSaveState;
  /** Fit to show the user. */
  readonly message: string;
}

/** A request the stored vehicles call for. */
type Task =
  | { readonly put: string; readonly content: string; readonly revision: string | null }
  | { readonly delete: string; readonly revision: string };

/** Ends a pass: nothing more can be done until something changes. */
class Halt extends Error {
  constructor(
    readonly offline: boolean,
    readonly retryMs = VEHICLE_CHECK_MS,
  ) {
    super('vehicle sync halted');
  }
}

/** `name`, marked as this device's version of it. */
export function deviceCopyName(name: string): string {
  const suffix = ' (this device)';
  return name.slice(0, VEHICLE_LIMITS.name - suffix.length).trimEnd() + suffix;
}

/**
 * Keeps the vehicles the user saved to their account in step with it (T41), and brings the
 * account's vehicles to this browser. The browser's copy is the one worked on. When both changed,
 * both are kept.
 */
@Service()
export class VehicleSync {
  private readonly session = inject(Session);
  private readonly vehicles = inject(VehicleStore);
  private readonly queue = inject(AccountQueue);
  private readonly window = inject(DOCUMENT).defaultView!;
  /** Off without a server that can know the user. */
  readonly available = !!this.session.server;

  private readonly userId = computed(() => this.session.user()?.id ?? null);
  private readonly listing = signal<{
    readonly user: string;
    readonly vehicles: readonly AccountVehicle[];
  } | null>(null);
  private readonly offline = signal(false);
  private readonly problems = signal<Readonly<Record<string, string>>>({});

  /** The signed-in user's account vehicles, or null while not known. */
  readonly remote = computed(() => {
    const listing = this.listing();
    return listing && listing.user === this.userId() ? listing.vehicles : null;
  });
  readonly notices = computed(() =>
    this.vehicles.notices().filter(({ user }) => user === this.userId()),
  );

  /** Saves the server turned down, not to be repeated as they are until then. */
  private readonly refused = new Map<string, { content: string; until: number }>();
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
    document.addEventListener('visibilitychange', now);
    this.window.addEventListener('online', now);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.timer);
      document.removeEventListener('visibilitychange', now);
      this.window.removeEventListener('online', now);
    });
    effect(() => {
      this.userId();
      untracked(() => {
        this.problems.set({});
        this.refused.clear();
        this.offline.set(false);
        this.soon(0);
      });
    });
    // What the user changes, not what a pass records about sending it: a refused save would
    // otherwise be tried again at once.
    const changes = computed(() =>
      JSON.stringify([
        this.vehicles.vehicles(),
        Object.entries(this.vehicles.links()).map(([id, { user, removed }]) => [id, user, removed]),
      ]),
    );
    effect(() => {
      changes();
      untracked(() => this.soon(VEHICLE_SAVE_DELAY_MS));
    });
  }

  /** Where a vehicle of this browser stands. */
  status(id: string): VehicleSaveStatus {
    const link = this.vehicles.links()[id];
    const say = (state: VehicleSaveState, message: string) => ({ state, message });
    const vehicle = this.vehicles.vehicles().find((v) => v.id === id);
    if (!this.available || !link || !vehicle) return say('none', '');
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
    if (this.vehicles.failed()) {
      return say('failed', 'Not saving to your account while this browser cannot store changes.');
    }
    const problem = this.problems()[id];
    if (problem) return say('failed', problem);
    if (this.offline()) {
      return say(
        'offline',
        'The server cannot be reached. Changes are kept here and sent to your account later.',
      );
    }
    if (link.removed !== undefined) return say('waiting', 'Waiting to remove from your account.');
    return link.base === vehicleContent(vehicle)
      ? say('saved', 'Saved to your account.')
      : say('waiting', 'Waiting to save to your account.');
  }

  /**
   * Whether the account a vehicle is saved to may be told to drop it now: by its own user, or while
   * nobody can be told apart (offline).
   */
  mayRemove(id: string): boolean {
    const link = this.vehicles.links()[id];
    if (!this.available || !link) return false;
    const user = this.userId();
    return user ? link.user === user : this.session.status() === 'unknown';
  }

  /** Saves a vehicle of this browser to `user`'s account, from now on. */
  link(id: string, user: string): void {
    if (user !== this.userId()) {
      throw new AccountError('You are no longer signed in as before. Nothing was changed.');
    }
    const kept = this.vehicles.update(({ links }) =>
      links[id]
        ? {}
        : { links: { ...links, [id]: { user, revision: null, base: null, sent: null } } },
    );
    if (!kept) throw new AccountError('This browser could not record that, so nothing was saved.');
    this.soon(0);
  }

  /**
   * Removes a vehicle from `user`'s account, keeping it in this browser. Asked for offline, it is
   * sent later.
   */
  unlink(id: string, user: string): void {
    this.checkMayRemove(id, user);
    this.vehicles.update(({ links }) => {
      const { [id]: link, ...rest } = links;
      if (!link) return {};
      // One never sent is not in the account to remove.
      return link.revision === null && link.sent === null
        ? { links: rest }
        : { links: { ...rest, [id]: { ...link, removed: link.revision ?? '' } } };
    });
    this.soon(0);
  }

  /**
   * Deletes a vehicle from this browser. With `user`, also from their account, as far as they may
   * be asked for it now.
   */
  delete(id: string, user: string | null): void {
    if (user !== null) this.checkMayRemove(id, user);
    this.vehicles.remove(id, user !== null);
    this.soon(0);
  }

  /** Removes a vehicle from the account now, only as `revision`. A copy here stays, unlinked. */
  removeFromAccount(id: string, user: string, revision: string): Promise<void> {
    return this.queue.exclusive(async () => {
      if (user !== this.userId()) {
        throw new AccountError('You are no longer signed in as before. Nothing was changed.');
      }
      let response: Response;
      try {
        response = await this.send(user, address(id, revision), { method: 'DELETE' });
      } catch (error) {
        if (!(error instanceof Halt)) throw error;
        throw new AccountError('Your account could not be reached. Nothing was changed.');
      }
      if (response.status === 409) {
        this.soon(0);
        throw new AccountError(
          'The vehicle in your account has changed, perhaps on another device, so it was not ' +
            'removed. Check what is there now and try again.',
        );
      }
      // Already gone counts as removed.
      if (!response.ok && response.status !== 404) {
        throw new AccountError(`The server did not accept the request (${response.status}).`);
      }
      this.dropLink(id, user);
      this.listing.update(
        (listing) =>
          listing && { ...listing, vehicles: listing.vehicles.filter((v) => v.id !== id) },
      );
    });
  }

  dismiss(noticeId: string): void {
    this.vehicles.update(({ notices }) => ({
      notices: notices.filter(({ id }) => id !== noticeId),
    }));
  }

  /** Brings everything up to date. Never rejects. */
  refresh(): Promise<void> {
    return this.queue.exclusive(() => this.pass()).catch(() => undefined);
  }

  private async pass(): Promise<void> {
    if (!this.available) return;
    let next = VEHICLE_CHECK_MS;
    try {
      const user = this.userId();
      if (!user) {
        // Offline at start leaves nobody known: ask again while there is something to save.
        if (this.session.status() === 'unknown' && Object.keys(this.vehicles.links()).length) {
          await this.session.refresh();
        }
        return;
      }
      // Storage that failed could forget what was brought in, and then send what is older over it.
      if (this.vehicles.failed()) return;
      const remote = await this.list(user);
      // A server from before account vehicles.
      if (!remote) return;
      this.offline.set(false);
      const byId = new Map(remote.map((entry) => [entry.id, entry]));
      const ids = new Set([...byId.keys(), ...Object.keys(this.vehicles.links())]);
      for (const id of ids) await this.reconcile(user, id, byId.get(id));
      this.selectDefault(user);
    } catch (error) {
      if (error instanceof Halt) {
        this.offline.set(error.offline);
        next = error.retryMs;
      } else {
        console.error(error);
      }
    } finally {
      this.soon(next);
    }
  }

  private async list(user: string): Promise<readonly AccountVehicle[] | null> {
    const response = await this.send(user, PATH);
    if (response.status === 404) return null;
    if (!response.ok) throw this.halt(response);
    const body = (await response.json().catch(() => null)) as { vehicles?: unknown } | null;
    if (!Array.isArray(body?.vehicles)) throw new Halt(true);
    const vehicles = (body.vehicles as Record<string, unknown>[]).flatMap((entry) => {
      const { id, revision } = entry ?? {};
      if (typeof id !== 'string' || typeof revision !== 'string') return [];
      const raw = (entry['vehicle'] ?? {}) as Record<string, unknown>;
      let vehicle: Vehicle | null = null;
      try {
        vehicle = parseVehicle(raw);
        if (vehicle.id !== id) vehicle = null;
      } catch {
        // Kept on the server as it is.
      }
      const name = vehicle?.name ?? (typeof raw['name'] === 'string' ? raw['name'] : 'Vehicle');
      return [{ id, revision, vehicle, name }];
    });
    this.listing.set({ user, vehicles });
    return vehicles;
  }

  private async reconcile(
    user: string,
    id: string,
    remote: AccountVehicle | undefined,
  ): Promise<void> {
    this.check(user);
    let task: Task | null = null;
    this.vehicles.update((garage) => {
      const outcome = decide(garage, user, id, remote);
      task = outcome.task ?? null;
      return outcome.change ?? {};
    });
    // Without a record of what is sent, nothing is.
    if (!task || this.vehicles.failed()) return;
    await this.perform(user, task);
  }

  private async perform(user: string, task: Task): Promise<void> {
    if ('delete' in task) {
      const response = await this.send(user, address(task.delete, task.revision), {
        method: 'DELETE',
      });
      if (response.ok || response.status === 404) return this.dropLink(task.delete, user);
      // Changed since the list was read: the next pass sees.
      if (response.status === 409) return this.soon(VEHICLE_SAVE_DELAY_MS);
      throw this.halt(response);
    }
    const { put: id, content, revision } = task;
    const refused = this.refused.get(id);
    if (refused?.content === content && Date.now() < refused.until) return;
    const before = this.vehicles.links()[id]?.sent ?? null;
    if (!this.patchLink(id, user, { sent: content })) return;
    let response: Response;
    try {
      response = await this.send(user, address(id), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: `{"vehicle":${content},"revision":${JSON.stringify(revision)}}`,
      });
    } catch (error) {
      // Turned away by sign-in, so it did not arrive.
      if (error instanceof Halt && !error.offline) this.patchLink(id, user, { sent: before });
      throw error;
    }
    if (response.ok) {
      const body = (await response.json().catch(() => ({}))) as { revision?: unknown };
      if (typeof body.revision !== 'string') throw new Halt(true);
      // A removal asked for while this was on its way is of what has just been saved.
      const removal = this.vehicles.links()[id]?.removed !== undefined;
      this.patchLink(id, user, {
        revision: body.revision,
        base: content,
        sent: null,
        ...(removal ? { removed: body.revision } : {}),
      });
      this.problems.update(({ [id]: _, ...rest }) => rest);
      return;
    }
    // Refused, so nothing was stored. A gateway's error does not say.
    if (response.status < 500 || response.status === 507) {
      this.patchLink(id, user, { sent: before });
    }
    // Changed or removed since the list was read: the next pass sees.
    if (response.status === 409 || response.status === 404) {
      return this.soon(VEHICLE_SAVE_DELAY_MS);
    }
    if (response.status === 429 || (response.status >= 500 && response.status !== 507)) {
      throw this.halt(response);
    }
    const message =
      response.status === 507
        ? 'There is no room left to save this vehicle. It is still in this browser.'
        : `The server did not accept the request (${response.status}).`;
    // Room may be made by the next check; nothing but a change helps the others.
    const until = response.status === 507 ? Date.now() + VEHICLE_CHECK_MS / 2 : Infinity;
    this.refused.set(id, { content, until });
    this.problems.update((all) => ({ ...all, [id]: message }));
  }

  /**
   * With no choice made in this browser, takes the account's vehicle that goes farthest. A choice,
   * that of no vehicle included, is never changed.
   */
  private selectDefault(user: string): void {
    this.check(user);
    this.vehicles.update(({ vehicles, selectedId, links }) => {
      if (selectedId !== undefined) return {};
      const best = vehicles
        .filter(({ id }) => links[id]?.user === user && links[id].removed === undefined)
        .sort((a, b) => vehicleRangeMeters(b) - vehicleRangeMeters(a))[0];
      return best ? { selectedId: best.id } : {};
    });
  }

  /** Changes a link of `user`'s that is still there. False if nothing was recorded. */
  private patchLink(id: string, user: string, patch: Partial<VehicleLink>): boolean {
    let found = false;
    const kept = this.vehicles.update(({ links }) => {
      const link = links[id];
      found = link?.user === user;
      return found ? { links: { ...links, [id]: { ...link, ...patch } } } : {};
    });
    return found && kept;
  }

  private dropLink(id: string, user: string): void {
    this.vehicles.update(({ links }) => {
      if (links[id]?.user !== user) return {};
      const { [id]: _, ...rest } = links;
      return { links: rest };
    });
  }

  private checkMayRemove(id: string, user: string): void {
    if (this.vehicles.links()[id]?.user !== user || !this.mayRemove(id)) {
      throw new AccountError('You are no longer signed in as before. Nothing was changed.');
    }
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
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...init,
        headers: { ...init.headers, [USER_HEADER]: user },
      });
    } catch (error) {
      throw new Halt(!(error instanceof SignInRequiredError));
    }
    if (!response.ok) {
      const body = (await response
        .clone()
        .json()
        .catch(() => null)) as { error?: { code?: unknown } } | null;
      if (body?.error?.code === 'user-changed' || body?.error?.code === 'signed-out') {
        await this.session.refresh();
        throw new Halt(false, VEHICLE_SAVE_DELAY_MS);
      }
    }
    return response;
  }

  /** For an answer that says to try again later. */
  private halt(response: Response): Halt {
    const seconds = Number(response.headers.get('Retry-After'));
    const retry = seconds > 0 ? seconds * 1000 : VEHICLE_CHECK_MS;
    if (response.status === 429) this.notBefore = Date.now() + retry;
    return new Halt(response.status !== 429, retry);
  }

  /** Has a pass run within `delay`. A later request never puts off an earlier one. */
  private soon(delay: number): void {
    if (!this.available || this.destroyed) return;
    const due = Math.max(Date.now() + delay, this.notBefore);
    // A pause asked for by the server also puts off what was already scheduled.
    if (due >= this.due && this.due >= this.notBefore) return;
    clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(
      () => {
        this.due = Infinity;
        void this.refresh();
      },
      Math.max(0, due - Date.now()),
    );
  }
}

const address = (id: string, revision?: string) =>
  `${PATH}/${encodeURIComponent(id)}` +
  (revision === undefined ? '' : `?revision=${encodeURIComponent(revision)}`);

/**
 * What the stored vehicle `id` and the account's copy `remote` call for, for `user`: a change to
 * what is stored, a request, or neither. Pure, so that it is judged and applied in one step.
 */
function decide(
  garage: Garage,
  user: string,
  id: string,
  remote: AccountVehicle | undefined,
): { change?: Partial<Garage>; task?: Task } {
  const { vehicles, links, notices, selectedId, unknown } = garage;
  const link = links[id];
  // Another account's, or an entry this version cannot read: left alone.
  if (link && link.user !== user) return {};
  if (unknown.some((entry) => (entry as { id?: unknown } | null)?.id === id)) return {};
  const local = vehicles.find((vehicle) => vehicle.id === id);
  const theirs = remote?.vehicle ? vehicleContent(remote.vehicle) : null;
  const { [id]: _, ...others } = links;
  const inStep = (revision: string, base: string): VehicleLink => ({
    user,
    revision,
    base,
    sent: null,
  });
  const note = (text: string) => [...notices, { id: createId(), user, text }];

  if (link?.removed !== undefined) {
    if (!remote) return { change: { links: others } };
    if (remote.revision === link.removed || (theirs !== null && theirs === link.sent)) {
      return { task: { delete: id, revision: remote.revision } };
    }
    // Changed elsewhere since the user asked: what they have not seen is not removed.
    const { removed: __, ...kept } = link;
    return {
      change: {
        // Without a copy here, the account's is brought back by the next pass.
        links: local ? { ...others, [id]: kept } : others,
        notices: note(
          `“${remote.name}” was changed elsewhere, so it was not removed from your account.`,
        ),
      },
    };
  }
  // One this version cannot read is neither copied here nor written over.
  if (remote && !remote.vehicle) return {};

  if (!local) {
    if (!remote) return link ? { change: { links: others } } : {};
    return {
      change: {
        vehicles: [...vehicles, remote.vehicle!],
        links: { ...others, [id]: inStep(remote.revision, theirs!) },
      },
    };
  }
  const mine = vehicleContent(local);
  /** Puts the account's version under `id`, and this browser's beside it. */
  const keepBoth = (linked: boolean) => {
    const copy = { ...local, id: createId(), name: deviceCopyName(local.name) };
    return {
      vehicles: [...vehicles.map((v) => (v.id === id ? remote!.vehicle! : v)), copy],
      // What this browser had chosen stays chosen.
      selectedId: selectedId === id ? copy.id : selectedId,
      links: {
        ...others,
        [id]: inStep(remote!.revision, theirs!),
        ...(linked ? { [copy.id]: { user, revision: null, base: null, sent: null } } : {}),
      },
      notices: note(
        `“${remote!.name}” differed here and in your account, so both are kept. The one from ` +
          `this device is now “${copy.name}”.`,
      ),
    };
  };

  if (!link) {
    if (!remote) return {};
    if (mine !== theirs) return { change: keepBoth(false) };
    return { change: { links: { ...others, [id]: inStep(remote.revision, mine) } } };
  }
  if (!remote) {
    if (link.revision === null && link.sent === null) {
      return { task: { put: id, content: mine, revision: null } };
    }
    // Removed elsewhere, or sent with no answer heard: sending it again could bring it back.
    return {
      change: {
        links: others,
        notices: note(
          link.revision === null
            ? `It is not known whether “${local.name}” reached your account, so it is no longer ` +
                'being saved. To send it, choose “Save to account”.'
            : `“${local.name}” was removed from your account elsewhere. The one in this browser ` +
                'is kept and no longer saved to your account.',
        ),
      },
    };
  }
  if (mine === theirs) {
    return { change: { links: { ...others, [id]: inStep(remote.revision, mine) } } };
  }
  // The account still holds what this browser last knew of, or sent.
  if (theirs === link.base || theirs === link.sent) {
    return { task: { put: id, content: mine, revision: remote.revision } };
  }
  if (mine === link.base) {
    return {
      change: {
        vehicles: vehicles.map((v) => (v.id === id ? remote.vehicle! : v)),
        links: { ...others, [id]: inStep(remote.revision, theirs!) },
      },
    };
  }
  return { change: keepBoth(true) };
}
