import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { createStop, createTrip, type Trip } from '@roadtrip/core';
import * as Y from 'yjs';
import { DENVER, MOAB, setUp } from '../route-builder/test-setup.spec-helper';
import { writeTrip } from '../trips/trip-doc';
import TripsPage from '../trips/trips-page';
import { CoEditing, parseInvite } from './co-editing';
import { CoEditingPanel } from './co-editing-panel';
import JoinPage from './join-page';
import { toBase64 } from './protocol';

const SERVER = 'https://share.example';
const ROOM = 'r'.repeat(22);
const KEY = 'k'.repeat(43);
const OWNER = 'o'.repeat(43);

const stateOf = (trip: Trip) => {
  const doc = new Y.Doc();
  writeTrip(doc, trip);
  return {
    update: toBase64(Y.encodeStateAsUpdate(doc)),
    sv: toBase64(Y.encodeStateVector(doc)),
  };
};

interface Sent {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** A share server that holds `trip`, if given one. */
function fakeServer(trip?: Trip) {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({
      url,
      method: init.method!,
      headers: init.headers as Record<string, string>,
      body: (init.body as string | undefined) ?? '',
    });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    if (url.endsWith('/api/rooms')) {
      return Response.json({ id: ROOM, key: KEY, owner: OWNER }, { status: 201 });
    }
    if (!trip) return new Response(null, { status: 204 });
    return Response.json({ revision: 1, ...stateOf(trip), activity: [] });
  });
  return sent;
}

async function start() {
  TestBed.configureTestingModule({ providers: [provideRouter([])] });
  const setup = await setUp();
  localStorage.setItem('roadtrip:share-server', SERVER);
  return { ...setup, coEditing: TestBed.inject(CoEditing) };
}

const theirs = (id?: string) =>
  createTrip({
    now: '2026-12-20T12:00:00.000Z',
    ...(id ? { id } : {}),
    name: 'Theirs',
    stops: [createStop(MOAB)],
  });

describe('CoEditing', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads invite links', () => {
    expect(parseInvite(`id=${ROOM}&key=${KEY}`)).toEqual({ server: null, room: ROOM, key: KEY });
    expect(parseInvite(`id=${ROOM}&key=${KEY}&server=${SERVER}/`)?.server).toBe(SERVER);
    for (const bad of [
      '',
      `id=${ROOM}`,
      `id=${ROOM}&key=short`,
      `id=../${ROOM.slice(3)}&key=${KEY}`,
      `id=${ROOM}&key=${KEY}&server=javascript:alert(1)`,
    ]) {
      expect(parseInvite(bad)).toBeNull();
    }
  });

  it('shares the open trip, sending secrets in headers only, and ends it', async () => {
    const sent = fakeServer();
    const { store, coEditing } = await start();
    store.addStop(DENVER);
    coEditing.setName('Ana');
    await coEditing.start();
    TestBed.tick();

    const link = coEditing.link()!;
    const invite = new URL(coEditing.inviteLink(link));
    expect(invite.pathname).toBe('/join');
    expect(invite.search).toBe('');
    expect(parseInvite(invite.hash.slice(1))).toEqual({ server: SERVER, room: ROOM, key: KEY });
    expect(invite.href).not.toContain(OWNER);
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(1));
    expect(sent[1].headers['Authorization']).toBe(`Bearer ${KEY}`);

    await coEditing.stop(store.trip()!.id);
    TestBed.tick();
    expect(coEditing.link()).toBeNull();
    expect(sent.at(-1)!.method).toBe('DELETE');
    expect(sent.at(-1)!.headers['Authorization']).toBe(`Bearer ${OWNER}`);
    for (const { url, body } of sent) {
      expect(url + body).not.toContain(KEY);
      expect(url + body).not.toContain(OWNER);
    }
  });

  it('saves the trip an invite is for and follows it', async () => {
    const trip = theirs();
    fakeServer(trip);
    const { store, coEditing } = await start();
    const own = store.trip()!.id;
    await coEditing.join(SERVER, { server: null, room: ROOM, key: KEY });

    expect(store.trip()).toEqual(trip);
    expect(store.trips().map(({ id }) => id)).toContain(own);
    expect(coEditing.link()).toEqual({ server: SERVER, room: ROOM, key: KEY });
    // Again, as when the link is opened twice.
    await coEditing.join(SERVER, { server: null, room: ROOM, key: KEY });
    expect(store.trips()).toHaveLength(2);
  });

  it('can join again after leaving, or after deleting the trip', async () => {
    const trip = theirs();
    fakeServer(trip);
    const { store, coEditing } = await start();
    const invite = { server: null, room: ROOM, key: KEY };
    await coEditing.join(SERVER, invite);
    coEditing.leave(trip.id);
    expect(coEditing.link()).toBeNull();
    await coEditing.join(SERVER, invite);
    expect(coEditing.link()?.key).toBe(KEY);
    await store.deleteTrip(trip.id);
    await coEditing.join(SERVER, invite);
    expect(store.trip()).toEqual(trip);
  });

  it('refuses an invite naming a private trip, and sends nothing of it', async () => {
    const { store, coEditing } = await start();
    store.addStop(DENVER);
    const own = store.trip()!;
    const sent = fakeServer(theirs(own.id));
    await expect(coEditing.join(SERVER, { server: null, room: ROOM, key: KEY })).rejects.toThrow(
      'already saved',
    );
    TestBed.tick();
    expect(coEditing.link()).toBeNull();
    expect(store.trip()).toEqual(own);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).not.toContain('Denver');
  });

  it('ends the sharing when its owner deletes the trip', async () => {
    const sent = fakeServer();
    const { store, coEditing } = await start();
    await coEditing.start();
    const { id, name } = store.trip()!;
    expect(coEditing.roleIn(id)).toBe('owner');

    expect(await coEditing.deleteTrip(id, name)).toBe(true);
    const ended = sent.filter(({ method }) => method === 'DELETE');
    expect(ended.map(({ url }) => url)).toEqual([`${SERVER}/api/rooms/${ROOM}`]);
    expect(ended[0].headers['Authorization']).toBe(`Bearer ${OWNER}`);
    expect(store.trips().map((trip) => trip.id)).not.toContain(id);
    expect(coEditing.stillShared()).toEqual([]);
    expect(localStorage.getItem('roadtrip:rooms')).not.toContain(OWNER);
  });

  it('keeps a way to end the sharing when the server cannot be reached', async () => {
    fakeServer();
    const { store, coEditing } = await start();
    await coEditing.start();
    const { id } = store.trip()!;
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('offline')));
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
    const fixture = TestBed.createComponent(TripsPage);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const button = (label: string) =>
      [...element.querySelectorAll('button')].find(
        (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === label,
      )!;

    button(`Delete ${store.trips()[0].label}`).click();
    await fixture.whenStable();
    expect(element.textContent).toContain('also ends the sharing for everyone');
    button('Delete trip').click();
    await vi.waitFor(() => expect(element.textContent).toContain('still shared'));
    expect(store.trips().map((trip) => trip.id)).not.toContain(id);
    expect(coEditing.stillShared()).toEqual([{ tripId: id, name: 'Untitled trip' }]);

    // Reloaded later, with the server back.
    const sent = fakeServer();
    button('Stop sharing Untitled trip').click();
    await vi.waitFor(() => expect(coEditing.stillShared()).toEqual([]));
    expect(sent.at(-1)!.method).toBe('DELETE');
    expect(sent.at(-1)!.headers['Authorization']).toBe(`Bearer ${OWNER}`);
  });

  it('drops the key when a guest deletes the trip', async () => {
    const trip = theirs();
    const sent = fakeServer(trip);
    const { coEditing } = await start();
    await coEditing.join(SERVER, { server: null, room: ROOM, key: KEY });
    expect(coEditing.roleIn(trip.id)).toBe('guest');

    expect(await coEditing.deleteTrip(trip.id, trip.name)).toBe(true);
    expect(localStorage.getItem('roadtrip:rooms')).not.toContain(KEY);
    expect(sent.filter(({ method }) => method === 'DELETE')).toEqual([]);
  });

  it('does not let an invite replace the key that ends a sharing', async () => {
    fakeServer();
    const { store, coEditing } = await start();
    await coEditing.start();
    const { id, name } = store.trip()!;
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('offline')));
    await coEditing.deleteTrip(id, name);
    fakeServer(theirs(id));
    await expect(
      coEditing.join(SERVER, { server: null, room: 'x'.repeat(22), key: KEY }),
    ).rejects.toThrow('still shares');
    expect(coEditing.stillShared()).toHaveLength(1);
  });

  it('shows a panel that starts sharing and then offers the invite', async () => {
    fakeServer();
    const { coEditing } = await start();
    const fixture = TestBed.createComponent(CoEditingPanel);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const button = (label: string) =>
      [...element.querySelectorAll('button')].find((b) => b.textContent!.trim() === label);
    button('Start editing together')!.click();
    await vi.waitFor(() => expect(element.querySelector('#invite-link')).not.toBeNull());
    expect(element.querySelector<HTMLInputElement>('#invite-link')!.value).toContain('/join#id=');
    expect(button('Stop sharing')).toBeDefined();
    expect(button('Leave')).toBeUndefined();
    expect(coEditing.link()).not.toBeNull();
  });

  it('asks before contacting the server in an invite', async () => {
    const sent = fakeServer();
    await start();
    const fixture = TestBed.createComponent(JoinPage);
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('no invite');
    expect(sent).toEqual([]);
  });
});
