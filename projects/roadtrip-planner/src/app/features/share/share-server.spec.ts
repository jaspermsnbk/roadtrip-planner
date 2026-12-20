import { TestBed } from '@angular/core/testing';
import { createStop, createTrip, encodeShareTrip } from '@roadtrip/core';
import { DEFAULT_RUNTIME_CONFIG, RUNTIME_CONFIG } from '../../config/runtime-config';
import { ShareServer, parseServerFragment, serverAddress } from './share-server';

const SERVER = 'https://share.test';
const ID = 'a'.repeat(22);
const trip = createTrip({
  now: '2026-12-19T00:00:00.000Z',
  name: 'West',
  stops: [createStop({ name: 'Moab', location: { lng: -109.55, lat: 38.57 } })],
});

function server(shareServerUrl = SERVER) {
  TestBed.configureTestingModule({
    providers: [
      { provide: RUNTIME_CONFIG, useValue: { ...DEFAULT_RUNTIME_CONFIG, shareServerUrl } },
    ],
  });
  return TestBed.inject(ShareServer);
}

const fetchMock = vi.fn<typeof fetch>();
const answer = (status: number, body?: object) =>
  fetchMock.mockResolvedValueOnce(new Response(body ? JSON.stringify(body) : null, { status }));

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('addresses and fragments', () => {
  it('accepts http and https base addresses only', () => {
    expect(serverAddress(' https://share.test/api/ ')).toBe('https://share.test/api');
    for (const bad of ['share.test', 'javascript:alert(1)', 'https://u@share.test', 'https:x']) {
      expect(serverAddress(bad)).toBeNull();
    }
  });

  it('tells a server link from a link that holds the trip', () => {
    expect(parseServerFragment(`id=${ID}`)).toEqual({ id: ID, server: null });
    expect(parseServerFragment(`id=${ID}&server=https://other.test:8/x`)).toEqual({
      id: ID,
      server: 'https://other.test:8/x',
    });
    expect(parseServerFragment('1.abc')).toBeNull();
    expect(parseServerFragment('id=../../etc')).toBeNull();
    expect(parseServerFragment(`id=${ID}&server=file:///x`)).toBeNull();
  });
});

describe('ShareServer', () => {
  it('publishes a trip, remembers the key and revokes with it', async () => {
    const service = server();
    answer(201, { id: ID, token: 'secret' });
    const link = await service.publish(trip);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${SERVER}/api/shares`);
    expect(init!.signal).toBeDefined();
    expect(service.linkTo(link)).toMatch(new RegExp(`/share#id=${ID}$`));
    expect(service.linkTo(link)).not.toContain('secret');
    expect(localStorage.getItem('roadtrip:shares')).toContain('secret');

    answer(403);
    await expect(service.revoke(link)).rejects.toThrow('403');
    expect(service.links()).toHaveLength(1);
    answer(204);
    await service.revoke(link);
    expect(fetchMock.mock.calls[2][1]!.headers).toEqual({ Authorization: 'Bearer secret' });
    expect(service.links()).toEqual([]);
  });

  it('lists no link whose key could not be saved, unless it could not be revoked', async () => {
    const service = server();
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    answer(201, { id: ID, token: 't' });
    answer(204);
    await expect(service.publish(trip)).rejects.toThrow('no link was made');
    expect(service.links()).toEqual([]);
    answer(201, { id: ID, token: 't' });
    answer(500);
    await expect(service.publish(trip)).rejects.toThrow('Revoke it now');
    expect(service.links()).toHaveLength(1);
    full.mockRestore();
  });

  it('keeps a chosen address, and names it in links', async () => {
    const service = server('');
    expect(service.address()).toBe('');
    expect(service.setAddress('nonsense')).toBe(false);
    expect(service.setAddress('http://localhost:8787/')).toBe(true);
    expect(service.address()).toBe('http://localhost:8787');
    expect(service.trusts('http://localhost:8787')).toBe(true);
    expect(service.trusts('https://other.test')).toBe(false);
    answer(201, { id: ID, token: 't' });
    expect(service.linkTo(await service.publish(trip))).toContain('&server=http://localhost:8787');
    TestBed.resetTestingModule();
    expect(server('').address()).toBe('http://localhost:8787');
  });

  it('opens a stored trip and explains failures', async () => {
    const service = server();
    answer(200, { data: await encodeShareTrip(trip) });
    expect(await service.open(SERVER, ID)).toEqual(trip);
    answer(404);
    await expect(service.open(SERVER, ID)).rejects.toThrow('revoked');
    answer(200, { data: '1.damaged' });
    await expect(service.open(SERVER, ID)).rejects.toThrow('damaged');
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await expect(service.open(SERVER, ID)).rejects.toThrow('could not be reached');
    answer(429);
    await expect(service.publish(trip)).rejects.toThrow('Too many');
    expect(service.links()).toEqual([]);
  });
});
