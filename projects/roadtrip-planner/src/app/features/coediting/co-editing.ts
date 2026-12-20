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
import * as Y from 'yjs';
import { ShareServer, ShareServerError, serverAddress } from '../share/share-server';
import { TripStore } from '../trips/trip-store';
import { inspectUpdates } from './inspect-update';
import { MAX_EDITOR_NAME, fromBase64, toBase64, type Activity } from './protocol';
import { checkSharedDoc } from './shared-doc';
import { SyncSession, type SyncStatus } from './sync-session';

const ROOMS_KEY = 'roadtrip:rooms';
const NAME_KEY = 'roadtrip:editor-name';
const TIMEOUT_MS = 15_000;
const ID = /^[\w-]{22}$/;
const SECRET = /^[\w-]{43}$/;

/** How this browser takes part in a trip's co-editing. The secrets stay here. */
export interface RoomLink {
  readonly server: string;
  readonly room: string;
  /** Lets its holder edit. Absent once left; the rest is kept so that joining again works. */
  readonly key?: string;
  /** Ends the sharing for everyone; only whoever started it has one. */
  readonly owner?: string;
  /** The trip's name, kept when it is deleted, for the list of what is still shared. */
  readonly name?: string;
}

/** A trip that was deleted here while its sharing could not be ended. */
export interface StillShared {
  readonly tripId: string;
  readonly name: string;
}

export interface Invite {
  /** Null when the link names no server: the deployment's own is meant. */
  readonly server: string | null;
  readonly room: string;
  readonly key: string;
}

/** What follows `#` in an invite link; null if it is not one. */
export function parseInvite(fragment: string): Invite | null {
  const match = /^id=([\w-]{22})&key=([\w-]{43})(?:&server=(.+))?$/.exec(fragment);
  if (!match) return null;
  const [, room, key, server] = match;
  if (server === undefined) return { server: null, room, key };
  const address = serverAddress(server);
  return address ? { server: address, room, key } : null;
}

/**
 * Editing a trip with others (F11). While a shared trip is open, its document is kept in step with
 * the server's. Failures throw `ShareServerError`, with a message fit to show the user.
 */
@Service()
export class CoEditing {
  private readonly store = inject(TripStore);
  private readonly shareServer = inject(ShareServer);
  private readonly document = inject(DOCUMENT);
  private session: SyncSession | null = null;

  private readonly links = signal(this.storedLinks());
  private readonly statusState = signal<SyncStatus | null>(null);
  private readonly activityState = signal<readonly Activity[]>([]);
  private readonly nameState = signal((this.read(NAME_KEY) ?? '').slice(0, MAX_EDITOR_NAME));

  /** The open trip's link, or null when it is not shared from this browser. */
  readonly link = computed(() => {
    const id = this.store.trip()?.id;
    const link = id === undefined ? undefined : this.links()[id];
    return link?.key ? link : null;
  });
  readonly status = this.statusState.asReadonly();
  /** Sharing this browser started for trips it no longer has. */
  readonly stillShared = computed<readonly StillShared[]>(() => {
    // Until a trip is open, the list of trips is not known.
    if (!this.store.trip()) return [];
    const saved = new Set(this.store.trips().map(({ id }) => id));
    return Object.entries(this.links())
      .filter(([tripId, { owner }]) => owner && !saved.has(tripId))
      .map(([tripId, { name }]) => ({ tripId, name: name ?? 'A deleted trip' }));
  });
  /** Oldest first. */
  readonly activity = this.activityState.asReadonly();
  /** What others see this editor as. */
  readonly name = this.nameState.asReadonly();

  constructor() {
    // Changes only when there is another document or room to follow, not on every edit.
    const target = computed(
      () => {
        const link = this.link();
        return link && { ...link, tripId: this.store.trip()!.id };
      },
      {
        equal: (a, b) =>
          a?.tripId === b?.tripId &&
          a?.room === b?.room &&
          a?.server === b?.server &&
          a?.key === b?.key,
      },
    );
    effect((onCleanup) => {
      const next = target();
      if (!next) return;
      const session = untracked(() => this.follow(next.tripId, next));
      onCleanup(() => {
        session.stop();
        this.session = null;
        this.statusState.set(null);
        this.activityState.set([]);
      });
    });
    this.listen();
  }

  setName(name: string): void {
    this.nameState.set(name.slice(0, MAX_EDITOR_NAME));
    this.write(NAME_KEY, this.name());
  }

  inviteLink({ server, room, key }: RoomLink): string {
    const elsewhere = this.shareServer.isDeployment(server) ? '' : `&server=${server}`;
    return `${new URL('join', this.document.baseURI).href}#id=${room}&key=${key}${elsewhere}`;
  }

  /** 'owner' when this browser can end the sharing, 'guest' when it can only leave. */
  roleIn(tripId: string): 'owner' | 'guest' | null {
    const link = this.links()[tripId];
    if (link?.owner) return 'owner';
    return link?.key ? 'guest' : null;
  }

  /**
   * Deletes a trip, ending its sharing first if this browser started it, and leaving it otherwise.
   * Resolves false when the sharing could not be ended: it is then listed in `stillShared`.
   */
  async deleteTrip(tripId: string, name: string): Promise<boolean> {
    let ended = true;
    const link = this.links()[tripId];
    if (link?.owner) {
      // For `stillShared`. The token is already saved, so this failing loses only the name.
      this.save(tripId, { ...link, name });
      try {
        await this.stop(tripId);
      } catch {
        ended = false;
      }
    } else if (link?.key) {
      this.leave(tripId);
    }
    await this.store.deleteTrip(tripId);
    return ended;
  }

  /** Puts the open trip on the share server, ready to invite others. */
  async start(): Promise<void> {
    const trip = this.store.trip();
    const doc = this.store.doc;
    const server = this.shareServer.address();
    if (!trip || !doc || !server) return;
    const response = await this.send(`${server}/api/rooms`, 'POST', undefined, {
      name: this.name(),
      update: toBase64(Y.encodeStateAsUpdate(doc)),
    });
    if (response.status !== 201) throw refusal(response.status);
    const { id, key, owner } = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!matches(id, ID) || !matches(key, SECRET) || !matches(owner, SECRET)) {
      throw refusal(response.status);
    }
    const link = { server, room: id, key, owner };
    if (!this.save(trip.id, link)) {
      // Without the owner token it could never be ended.
      await this.end(link).catch(() => undefined);
      throw new ShareServerError(
        'This browser could not save the invite key, so the trip was not shared.',
      );
    }
  }

  /** Ends the sharing for everyone. Their copies and this one stay. */
  async stop(tripId: string): Promise<void> {
    const link = this.links()[tripId];
    if (!link) return;
    await this.end(link);
    this.save(tripId, { server: link.server, room: link.room });
  }

  /** Stops following the others' changes from this browser. */
  leave(tripId: string): void {
    const link = this.links()[tripId];
    if (link) this.save(tripId, { server: link.server, room: link.room });
  }

  /**
   * Opens the trip an invite is for, saving a copy here if there is none. A trip already saved here
   * is only ever linked to the room it came from: any other invite naming its id is refused, or its
   * contents would be sent to whoever made the invite.
   */
  async join(server: string, { room, key }: Invite): Promise<void> {
    const response = await this.send(`${server}/api/rooms/${room}/sync`, 'POST', key, {
      name: this.name(),
      sv: toBase64(Y.encodeStateVector(new Y.Doc())),
    });
    if (response.status === 404) {
      throw new ShareServerError('This invite no longer works: the trip is not shared any more.');
    }
    if (response.status !== 200) throw refusal(response.status);
    let update: Uint8Array;
    let tripId: string;
    try {
      update = fromBase64(((await response.json()) as { update: string }).update);
      inspectUpdates([update]);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, update);
      tripId = checkSharedDoc(doc).id;
    } catch {
      throw new ShareServerError('The server sent something that is not a trip.');
    }
    await this.store.ready;
    const old = this.links()[tripId];
    const sameRoom = old?.server === server && old.room === room;
    // Replacing the link would lose the only key that ends that sharing.
    if (old?.owner && !sameRoom) {
      throw new ShareServerError(
        'This browser still shares a trip with the same identity. To join, end that sharing first.',
      );
    }
    const saved = this.store.trips().some(({ id }) => id === tripId);
    if (saved && !sameRoom) {
      throw new ShareServerError(
        'A trip with the same identity is already saved in this browser and was not shared by ' +
          'this invite. To join, delete that trip under Trips first.',
      );
    }
    if (!this.save(tripId, { ...(sameRoom ? old : {}), server, room, key })) {
      throw new ShareServerError('This browser could not save the invite key.');
    }
    if (!saved) await this.store.joinTrip(update);
    else if (!(await this.store.openTrip(tripId))) {
      throw new ShareServerError('Your saved copy of this trip could not be read.');
    }
  }

  private follow(tripId: string, { server, room, key }: RoomLink): SyncSession {
    this.session = new SyncSession({
      doc: this.store.doc!,
      tripId,
      name: () => this.name(),
      send: (body, signal) =>
        this.request(`${server}/api/rooms/${room}/sync`, 'POST', key, body, signal),
      status: (status) => this.statusState.set(status),
      activity: (activity) => this.activityState.set(activity),
      hidden: () => this.document.visibilityState === 'hidden',
    });
    this.session.start();
    return this.session;
  }

  private listen(): void {
    const view = this.document.defaultView;
    if (!view) return;
    const catchUp = () => {
      if (this.document.visibilityState !== 'hidden') void this.session?.sync();
    };
    // Joining or leaving in another tab.
    const reload = ({ key }: StorageEvent) => {
      if (key === ROOMS_KEY) this.links.set(this.storedLinks());
    };
    this.document.addEventListener('visibilitychange', catchUp);
    view.addEventListener('online', catchUp);
    view.addEventListener('storage', reload);
    inject(DestroyRef).onDestroy(() => {
      this.document.removeEventListener('visibilitychange', catchUp);
      view.removeEventListener('online', catchUp);
      view.removeEventListener('storage', reload);
    });
  }

  private async end({ server, room, owner }: RoomLink): Promise<void> {
    if (!owner) return;
    const response = await this.send(`${server}/api/rooms/${room}`, 'DELETE', owner);
    // Already gone counts as ended.
    if (response.status !== 204 && response.status !== 404) throw refusal(response.status);
  }

  /** Secrets go in a header only, never in an address that a server or proxy would log. */
  private request(
    url: string,
    method: string,
    secret: string | undefined,
    body: object | undefined,
    signal: AbortSignal,
  ): Promise<Response> {
    return fetch(url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
      },
      body: body && JSON.stringify(body),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  }

  private async send(
    url: string,
    method: string,
    secret?: string,
    body?: object,
  ): Promise<Response> {
    try {
      return await this.request(url, method, secret, body, new AbortController().signal);
    } catch {
      throw new ShareServerError('The share server could not be reached. Check its address.');
    }
  }

  private save(tripId: string, link: RoomLink): boolean {
    const links = { ...this.storedLinks(), [tripId]: link };
    if (!this.write(ROOMS_KEY, JSON.stringify(links))) return false;
    this.links.set(links);
    return true;
  }

  private storedLinks(): Readonly<Record<string, RoomLink>> {
    try {
      const value: unknown = JSON.parse(this.read(ROOMS_KEY) ?? '{}');
      return Object.fromEntries(
        Object.entries(value ?? {}).filter((entry): entry is [string, RoomLink] =>
          isLink(entry[1]),
        ),
      );
    } catch {
      return {};
    }
  }

  private read(key: string): string | null {
    try {
      return this.document.defaultView?.localStorage.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: string): boolean {
    try {
      this.document.defaultView!.localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

const matches = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);

function isLink(value: unknown): value is RoomLink {
  const link = (value ?? {}) as Record<string, unknown>;
  return (
    typeof link['server'] === 'string' &&
    serverAddress(link['server']) !== null &&
    matches(link['room'], ID) &&
    (link['key'] === undefined || matches(link['key'], SECRET)) &&
    (link['owner'] === undefined || matches(link['owner'], SECRET))
  );
}

function refusal(status: number): ShareServerError {
  if (status === 413) return new ShareServerError('This trip is too large for the server.');
  if (status === 429) {
    return new ShareServerError('Too many requests. Wait a minute and try again.');
  }
  if (status === 507) return new ShareServerError('The share server is full.');
  return new ShareServerError(`The share server did not accept the request (${status}).`);
}
