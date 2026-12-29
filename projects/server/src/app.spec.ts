import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createStop,
  createTrip,
  encodeShareTrip,
  overpassQuery,
  POI_CATEGORIES,
  ValhallaRoutingProvider,
} from '@roadtrip/core';
import { createApp } from './app';
import { readConfig } from './config';
import { clientKey } from './rate-limit';
import { Store } from './store';
import { Upstream } from './upstream';

const NOW = '2026-12-19T12:00:00.000Z';
const DENVER = { name: 'Denver', location: { lng: -104.99, lat: 39.739 } };
const MOAB = { name: 'Moab', location: { lng: -109.55, lat: 38.573 } };

/** A one-point Valhalla shape repeated: valid polyline6 for two points near 0,0. */
const SHAPE = '??AA';

function valhalla(body: string): Response {
  const { locations } = JSON.parse(body) as { locations: unknown[] };
  const leg = { summary: { length: 500, time: 18_000, has_toll: false }, shape: SHAPE };
  return Response.json({ trip: { legs: locations.slice(1).map(() => leg) } });
}

interface Sent {
  url: string;
  init: RequestInit;
}

function setUp(env: Record<string, string> = {}, respond?: (sent: Sent) => Response) {
  const sent: Sent[] = [];
  const send = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return respond ? respond({ url, init }) : valhalla(init.body as string);
  }) as typeof fetch;
  const config = readConfig({
    ROUTING_URL: 'http://router.test/valhalla/',
    GEOCODING_URL: 'http://geo.test',
    POI_URL: 'http://poi.test/api/interpreter',
    CORS_ORIGINS: 'http://app.test',
    ...env,
  });
  let time = Date.parse(NOW);
  const store = new Store(':memory:', config.maxStorageBytes);
  const app = createApp({
    config,
    store,
    upstream: new Upstream('test', send, () => time),
    remoteAddress: () => '203.0.113.7',
    now: () => new Date(time),
  });
  const request = (path: string, init?: RequestInit) => app.request(path, init);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const remove = (path: string, token?: string) =>
    request(path, {
      method: 'DELETE',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  return { app, sent, request, post, remove, advance: (ms: number) => (time += ms) };
}

const json = <T = Record<string, never>>(response: Response) => response.json() as Promise<T>;
type Created = { id: string; token: string };

const shareText = () => encodeShareTrip(createTrip({ now: NOW, stops: [createStop(DENVER)] }));

describe('signed-in user', () => {
  const ON = {
    AUTH_HEADER_SUB: 'Remote-Sub',
    AUTH_HEADER_NAME: 'Remote-Name',
    AUTH_HEADER_EMAIL: 'Remote-Email',
  };
  const ADA = {
    'Remote-Sub': 'abc-123',
    'Remote-Name': 'Ada Lovelace',
    'Remote-Email': 'ada@example.com',
  };
  const me = async (env: Record<string, string>, headers: HeadersInit) => {
    const response = await setUp(env).request('/api/me', { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    return json<{ user: unknown }>(response);
  };

  it('ignores forged headers while the setting is off', async () => {
    expect(await me({}, ADA)).toEqual({ user: null });
    // Name and email settings alone do not turn it on.
    const { AUTH_HEADER_NAME, AUTH_HEADER_EMAIL } = ON;
    expect(await me({ AUTH_HEADER_NAME, AUTH_HEADER_EMAIL }, ADA)).toEqual({ user: null });
  });

  const id = (subject: string) => createHash('sha256').update(subject).digest('base64url');

  it('answers with the name, email and a hash of the id, never the id', async () => {
    expect(await me(ON, ADA)).toEqual({
      user: { id: id('abc-123'), name: 'Ada Lovelace', email: 'ada@example.com' },
    });
  });

  it('keeps a user’s id when their name and email change, and tells users apart', async () => {
    const renamed = { ...ADA, 'Remote-Name': 'Countess', 'Remote-Email': 'countess@example.com' };
    expect(await me(ON, renamed)).toMatchObject({ user: { id: id('abc-123') } });
    expect(await me(ON, { ...ADA, 'Remote-Sub': 'abc-124' })).toMatchObject({
      user: { id: id('abc-124') },
    });
  });

  it('has a user with an id and no name or email', async () => {
    expect(await me(ON, { 'Remote-Sub': 'abc-123' })).toEqual({
      user: { id: id('abc-123'), name: null, email: null },
    });
    expect(await me({ AUTH_HEADER_SUB: 'X-Subject' }, { ...ADA, 'X-Subject': 'abc' })).toEqual({
      user: { id: id('abc'), name: null, email: null },
    });
  });

  it('has no user without the id header', async () => {
    const { 'Remote-Sub': _, ...rest } = ADA;
    expect(await me(ON, rest)).toEqual({ user: null });
    expect(await me(ON, { ...rest, 'Remote-Sub': '' })).toEqual({ user: null });
  });

  it('refuses an over-long or unprintable id and drops over-long text', async () => {
    expect(await me(ON, { ...ADA, 'Remote-Sub': 'a'.repeat(255) })).not.toEqual({ user: null });
    for (const sub of ['a'.repeat(256), 'a\tb', 'caf\u00e9']) {
      expect(await me(ON, { ...ADA, 'Remote-Sub': sub })).toEqual({ user: null });
    }
    const long = 'a'.repeat(321);
    expect(await me(ON, { ...ADA, 'Remote-Name': long, 'Remote-Email': long })).toEqual({
      user: { id: id('abc-123'), name: null, email: null },
    });
  });

  it('refuses a repeated id or email', async () => {
    const twice = (header: keyof typeof ADA, value: string) => {
      const headers = new Headers(ADA);
      headers.append(header, value);
      return headers;
    };
    expect(await me(ON, twice('Remote-Sub', 'someone-else'))).toEqual({ user: null });
    expect(await me(ON, twice('Remote-Sub', ADA['Remote-Sub']))).toEqual({ user: null });
    expect(await me(ON, twice('Remote-Email', 'eve@example.com'))).toEqual({
      user: { id: id('abc-123'), name: 'Ada Lovelace', email: null },
    });
  });

  it('reads a UTF-8 or Latin-1 name, commas included', async () => {
    const bytes = String.fromCharCode(...new TextEncoder().encode('Lovelace, Zo\u00eb'));
    for (const name of [bytes, 'Lovelace, Zo\u00eb']) {
      expect(await me(ON, { ...ADA, 'Remote-Name': name })).toMatchObject({
        user: { name: 'Lovelace, Zo\u00eb' },
      });
    }
  });

  it('stops the server on a header setting that is not a header name', () => {
    expect(() => readConfig({ AUTH_HEADER_SUB: 'Remote-Sub: x' })).toThrow('AUTH_HEADER_SUB');
  });
});

describe('share service', () => {
  it('stores, returns and revokes a trip', async () => {
    const { request, post, remove } = setUp();
    const data = await shareText();
    const created = await post('/api/shares', { data });
    expect(created.status).toBe(201);
    const { id, token } = await json<Created>(created);
    expect(id).toMatch(/^[\w-]{22}$/);
    expect(token.length).toBeGreaterThanOrEqual(43);

    const fetched = await request(`/api/shares/${id}`);
    expect(await fetched.json()).toEqual({ data });
    expect(fetched.headers.get('Cache-Control')).toBe('no-store');

    expect((await remove(`/api/shares/${id}`)).status).toBe(403);
    expect((await remove(`/api/shares/${id}`, `${token}x`)).status).toBe(403);
    expect((await request(`/api/shares/${id}`)).status).toBe(200);
    expect((await remove(`/api/shares/${id}`, token)).status).toBe(204);
    expect((await request(`/api/shares/${id}`)).status).toBe(404);
    expect((await remove(`/api/shares/${id}`, token)).status).toBe(404);
  });

  it('keeps only a hash of the token, and nothing of a revoked trip', () => {
    const directory = mkdtempSync(join(tmpdir(), 'roadtrip-server-'));
    const contents = () =>
      readdirSync(directory)
        .map((file) => readFileSync(join(directory, file), 'latin1'))
        .join('');
    try {
      const store = new Store(join(directory, 'db.sqlite'), 1000);
      const { id, token } = store.create('share', 'secret-trip-text', NOW);
      expect(contents()).not.toContain(token);
      store.delete('share', id, token);
      // Closing folds the write-ahead log into the database.
      store.close();
      expect(contents()).not.toContain('secret-trip-text');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('refuses anything that is not a valid share text', async () => {
    const { post, request } = setUp();
    for (const body of [null, {}, { data: 5 }, { data: '1.nonsense' }, '{']) {
      expect((await post('/api/shares', body)).status).toBe(400);
    }
    const plain = await request('/api/shares', { method: 'POST', body: '{}' });
    expect(plain.status).toBe(415);
  });

  it('bounds the request size and the total stored', async () => {
    const small = setUp({ MAX_BODY_BYTES: '100' });
    expect((await small.post('/api/shares', { data: 'x'.repeat(200) })).status).toBe(413);
    const data = await shareText();
    const full = setUp({ MAX_STORAGE_BYTES: String(data.length + 10) });
    expect((await full.post('/api/shares', { data })).status).toBe(201);
    expect((await full.post('/api/shares', { data })).status).toBe(507);
  });

  it('limits how fast one client can write', async () => {
    const { post, advance } = setUp({ RATE_LIMIT_WRITE: '2' });
    expect((await post('/api/shares', {})).status).toBe(400);
    expect((await post('/api/shares', {})).status).toBe(400);
    const limited = await post('/api/shares', {});
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
    advance(60_000);
    expect((await post('/api/shares', {})).status).toBe(400);
  });

  it('believes X-Forwarded-For only behind a trusted proxy', async () => {
    const from = (address: string) => ({ 'X-Forwarded-For': address });
    const direct = setUp({ RATE_LIMIT_WRITE: '1' });
    await direct.post('/api/shares', {}, from('1.1.1.1'));
    expect((await direct.post('/api/shares', {}, from('2.2.2.2'))).status).toBe(429);
    const proxied = setUp({ RATE_LIMIT_WRITE: '1', TRUST_PROXY: '1' });
    await proxied.post('/api/shares', {}, from('9.9.9.9, 1.1.1.1'));
    expect((await proxied.post('/api/shares', {}, from('2.2.2.2'))).status).toBe(400);
    // The entries before the last are the client's own claim.
    expect((await proxied.post('/api/shares', {}, from('8.8.8.8, 1.1.1.1'))).status).toBe(429);
  });

  it('answers cross-origin requests from allowed origins only', async () => {
    const { request } = setUp();
    const preflight = (origin: string) =>
      request('/api/shares', {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
      });
    const allowed = await preflight('http://app.test');
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('http://app.test');
    const other = await preflight('http://evil.test');
    expect(other.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const none = setUp({ CORS_ORIGINS: '' });
    const closed = await none.request('/health', { headers: { Origin: 'http://app.test' } });
    expect(closed.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('health', () => {
  it('reports the build version', async () => {
    const dev = await setUp().request('/health');
    expect(await dev.json()).toEqual({ ok: true, version: 'dev' });
    const built = await setUp({ APP_VERSION: 'sha-abc1234' }).request('/health');
    expect(await built.json()).toEqual({ ok: true, version: 'sha-abc1234' });
  });
});

describe('public API', () => {
  const input = {
    name: 'West',
    settings: { travelers: 2, maxDriveMinutesPerDay: 360 },
    stops: [DENVER, { ...MOAB, costs: [{ category: 'lodging', amount: 100 }] }, DENVER],
  };

  it('creates a trip, reads its itinerary and estimates its cost', async () => {
    const { request, post, remove, sent } = setUp();
    const created = await post('/api/v1/trips', input);
    expect(created.status).toBe(201);
    const { id, token, trip } = await json<Created & { trip: { name: string; stops: [] } }>(
      created,
    );
    expect(trip.name).toBe('West');
    expect(await json(await request(`/api/v1/trips/${id}`))).toEqual({ trip });

    const itinerary = await json<{ distanceMeters: number; days: unknown[] }>(
      await request(`/api/v1/trips/${id}/itinerary`),
    );
    expect(itinerary.distanceMeters).toBe(1_000_000);
    expect(itinerary.days).toHaveLength(2);

    const cost = await json<{
      total: number;
      perTraveler: number;
      fuel: number;
      periodKind: string;
      periods: unknown[];
    }>(await request(`/api/v1/trips/${id}/cost`));
    expect(cost.periodKind).toBe('day');
    expect(cost.periods).toHaveLength(2);
    expect(cost.fuel).toBeGreaterThan(0);
    expect(cost.total).toBeCloseTo(cost.fuel + 100);
    expect(cost.perTraveler).toBeCloseTo(cost.total / 2);
    // The second computation reused the cached route.
    expect(sent.map(({ url }) => url)).toEqual(['http://router.test/valhalla/route']);

    // A trip is not a share: the two do not answer for each other.
    expect((await request(`/api/shares/${id}`)).status).toBe(404);
    expect((await remove(`/api/v1/trips/${id}`, 'wrong')).status).toBe(403);
    expect((await remove(`/api/v1/trips/${id}`, token)).status).toBe(204);
    expect((await request(`/api/v1/trips/${id}/cost`)).status).toBe(404);
  });

  it('says what is wrong with a trip', async () => {
    const { post } = setUp({ MAX_API_STOPS: '2' });
    const bad = await post('/api/v1/trips', { stops: [{ name: 'Nowhere' }] });
    expect(bad.status).toBe(400);
    expect((await json<{ error: { message: string } }>(bad)).error.message).toContain(
      'stops[0].location',
    );
    expect((await post('/api/v1/trips', { stops: [null] })).status).toBe(400);
    expect((await post('/api/v1/trips', [])).status).toBe(400);
    expect((await post('/api/v1/trips', input)).status).toBe(413);
  });

  it('handles a missing router, routing failures and endless schedules', async () => {
    const without = setUp({ ROUTING_URL: '' });
    const first = await json<Created>(await without.post('/api/v1/trips', input));
    expect((await without.request(`/api/v1/trips/${first.id}/itinerary`)).status).toBe(503);

    const failures: [Response, number, string][] = [
      [Response.json({ error_code: 442 }, { status: 400 }), 422, 'no-route'],
      [new Response('boom', { status: 500 }), 502, 'upstream-failed'],
    ];
    for (const [response, status, code] of failures) {
      const app = setUp({}, () => response);
      const { id } = await json<Created>(await app.post('/api/v1/trips', input));
      const failed = await app.request(`/api/v1/trips/${id}/itinerary`);
      expect(failed.status).toBe(status);
      expect((await json<{ error: { code: string } }>(failed)).error.code).toBe(code);
    }

    const long = setUp({}, () => {
      const leg = { summary: { length: 500, time: 1_000_000 }, shape: SHAPE };
      return Response.json({ trip: { legs: [leg, leg] } });
    });
    const { id } = await json<Created>(
      await long.post('/api/v1/trips', { ...input, settings: { maxDriveMinutesPerDay: 1 } }),
    );
    expect((await long.request(`/api/v1/trips/${id}/itinerary`)).status).toBe(422);
  });
});

describe('API limits', () => {
  const create = async (app: ReturnType<typeof setUp>, body: object) =>
    json<Created>(await app.post('/api/v1/trips', body));
  const code = async (response: Response) =>
    (await json<{ error: { code: string } }>(response)).error.code;

  it('refuses a far-flung trip before asking the router', async () => {
    const app = setUp({ MAX_API_ROUTE_KM: '100' });
    const { id } = await create(app, { stops: [DENVER, MOAB] });
    const response = await app.request(`/api/v1/trips/${id}/itinerary`);
    expect(response.status).toBe(422);
    expect(await code(response)).toBe('trip-too-long');
    expect(app.sent).toEqual([]);
  });

  it('stops once the routes it is sent are too large', async () => {
    const app = setUp({}, ({ init }) => {
      const { locations } = JSON.parse(init.body as string) as { locations: unknown[] };
      const leg = { summary: { length: 1, time: 1 }, shape: SHAPE };
      const legs = locations.slice(1).map(() => leg);
      return Response.json({ trip: { legs }, padding: 'x'.repeat(11_000_000) });
    });
    const stops = Array.from({ length: 60 }, (_, i) => ({
      ...DENVER,
      location: { lng: i / 100, lat: 0 },
    }));
    const { id } = await create(app, { stops });
    const response = await app.request(`/api/v1/trips/${id}/cost`);
    expect(await code(response)).toBe('route-too-large');
    expect(app.sent).toHaveLength(2);
  });

  it('schedules a detailed route over many days quickly, and no more than a year', async () => {
    // 100,000 points a tenth of a meter apart, in polyline6.
    const shape = '??' + 'A?'.repeat(100_000);
    const answer = (days: number) => () =>
      Response.json({
        trip: { legs: [{ summary: { length: 10, time: days * 3600 }, shape }] },
      });
    const body = { stops: [DENVER, MOAB], settings: { maxDriveMinutesPerDay: 60 } };
    const app = setUp({}, answer(360));
    const { id } = await create(app, body);
    const started = performance.now();
    const response = await app.request(`/api/v1/trips/${id}/cost`);
    expect((await json<{ periods: unknown[] }>(response)).periods).toHaveLength(360);
    expect(performance.now() - started).toBeLessThan(3000);

    const longer = setUp({}, answer(400));
    const other = await create(longer, body);
    const refused = await longer.request(`/api/v1/trips/${other.id}/itinerary`);
    expect(await code(refused)).toBe('trip-too-long');
  });

  it('refuses more costs than it will estimate, when the trip is made', async () => {
    const { post } = setUp();
    const costs = Array.from({ length: 2001 }, () => ({ category: 'food', amount: 1 }));
    const response = await post('/api/v1/trips', { stops: [{ ...DENVER, costs }] });
    expect(response.status).toBe(413);
    expect(await code(response)).toBe('too-many-costs');
  });

  it('frees the room of what is deleted, and counts what was already stored', () => {
    const directory = mkdtempSync(join(tmpdir(), 'roadtrip-server-'));
    try {
      const path = join(directory, 'db.sqlite');
      const store = new Store(path, 10);
      const first = store.create('share', '123456', NOW);
      expect(() => store.create('share', '123456', NOW)).toThrow('no room');
      store.delete('share', first.id, first.token);
      store.create('share', '123456', NOW);
      store.close();
      const reopened = new Store(path, 10);
      expect(() => reopened.create('share', '123456', NOW)).toThrow('no room');
      reopened.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('provider proxy', () => {
  const route = {
    locations: [
      { lat: 39, lon: -105 },
      { lat: 38, lon: -109 },
    ],
    costing: 'auto',
    units: 'kilometers',
    directions_type: 'maneuvers',
  };

  it('forwards a route to the configured router only, and caches it', async () => {
    const { request, sent, advance } = setUp();
    const send = () =>
      request('/proxy/routing/route?url=http://evil.test', {
        method: 'POST',
        headers: { Cookie: 'secret', 'X-Forwarded-Host': 'evil.test' },
        body: JSON.stringify({ ...route, id: 'extra' }),
      });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('http://router.test/valhalla/route');
    expect(sent[0].init.redirect).toBe('error');
    expect(sent[0].init.body).not.toContain('extra');
    expect(sent[0].init.headers).toEqual({
      'User-Agent': 'test',
      'Content-Type': 'text/plain;charset=UTF-8',
    });
    advance(60 * 60_000);
    await send();
    expect(sent).toHaveLength(2);
  });

  it('refuses other paths and requests', async () => {
    const { request, sent } = setUp();
    const post = (path: string, body: string) => request(path, { method: 'POST', body });
    expect((await post('/proxy/routing/status', '{}')).status).toBe(404);
    expect((await post('/proxy/routing/route', 'nonsense')).status).toBe(400);
    const truck = JSON.stringify({ ...route, costing: 'truck' });
    expect((await post('/proxy/routing/route', truck)).status).toBe(400);
    expect((await request('/proxy/geocoding/api/../status')).status).toBe(404);
    expect((await request('/proxy/geocoding/reverse?lat=999&lon=0')).status).toBe(400);
    expect((await request('/proxy/http://evil.test')).status).toBe(404);
    for (const data of [
      '[out:json];node(1);out;',
      `${overpassQuery(
        [
          [0, 0],
          [1, 1],
        ],
        1000,
        ['fuel'],
      )}node(1);out;`,
      overpassQuery(
        [
          [0, 0],
          [1, 1],
        ],
        900_000,
        ['fuel'],
      ),
    ]) {
      expect((await post('/proxy/poi', new URLSearchParams({ data }).toString())).status).toBe(400);
    }
    expect(sent).toEqual([]);
  });

  it('forwards whatever the planner asks the router, however long', async () => {
    const { app, sent } = setUp({}, ({ url, init }) => {
      if (url.endsWith('/route')) return valhalla(init.body as string);
      const { sources, targets } = JSON.parse(init.body as string) as Record<string, unknown[]>;
      const cell = { time: 1, distance: 1 };
      return Response.json({ sources_to_targets: sources.map(() => targets.map(() => cell)) });
    });
    const planner = new ValhallaRoutingProvider({
      baseUrl: 'http://server.test/proxy/routing',
      send: async (url, init) => app.request(url, init),
    });
    const points = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ lng: i / 100, lat: 1 }));
    expect((await planner.route({ waypoints: points(45) })).legs).toHaveLength(44);
    const matrix = await planner.matrix({ sources: points(2), targets: points(1500) });
    expect(matrix.durationsSeconds[1]).toHaveLength(1500);
    expect(sent.length).toBeGreaterThan(3);
  });

  it('forwards the queries the planner writes, and only known parameters', async () => {
    const { request, sent } = setUp({}, () => Response.json({ elements: [], features: [] }));
    const path = Array.from({ length: 150 }, (_, i) => [-105 + i / 1000, -39] as const);
    for (const categories of [POI_CATEGORIES, ...POI_CATEGORIES.map((one) => [one])]) {
      const data = overpassQuery(path, 8047, categories);
      const response = await request('/proxy/poi', {
        method: 'POST',
        body: new URLSearchParams({ data }).toString(),
      });
      expect(response.status).toBe(200);
    }
    await request('/proxy/geocoding/api?q=moab&limit=5&osm_tag=x&callback=y');
    expect(sent.at(-1)!.url).toBe('http://geo.test/api?q=moab&limit=5');
  });

  it('reports upstream errors without their bodies, and does not cache them', async () => {
    let calls = 0;
    const { request } = setUp({}, () => {
      calls++;
      return new Response('<script>internal-host</script>', {
        status: 429,
        headers: { 'Content-Type': 'text/html', 'Retry-After': '7' },
      });
    });
    const send = () => request('/proxy/geocoding/api?q=a');
    const response = await send();
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('7');
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(await response.text()).not.toContain('internal-host');
    await send();
    expect(calls).toBe(2);
  });

  it('keeps the router error number, which the planner acts on', async () => {
    const { request } = setUp({}, () =>
      Response.json({ error_code: 154, error: 'internal-host' }, { status: 400 }),
    );
    const response = await request('/proxy/routing/route', {
      method: 'POST',
      body: JSON.stringify(route),
    });
    const body = await json<{ error_code: number }>(response);
    expect(response.status).toBe(400);
    expect(body.error_code).toBe(154);
    expect(JSON.stringify(body)).not.toContain('internal-host');
  });

  it('turns an empty upstream answer into a plain failure', async () => {
    const { request } = setUp({}, () => new Response(null, { status: 204 }));
    expect((await request('/proxy/geocoding/api?q=a')).status).toBe(502);
  });

  it('refuses posts from pages of other sites', async () => {
    const { request, sent } = setUp();
    const post = (headers: Record<string, string>) =>
      request('/proxy/routing/route', { method: 'POST', headers, body: JSON.stringify(route) });
    expect((await post({ Origin: 'http://evil.test' })).status).toBe(403);
    expect((await post({ Origin: 'null' })).status).toBe(403);
    expect(sent).toEqual([]);
    expect((await post({ Origin: 'http://app.test' })).status).toBe(200);
    const own = { Origin: 'https://here.test', 'Sec-Fetch-Site': 'same-origin' };
    expect((await post(own)).status).toBe(200);
  });

  it('is off for a service that is not configured', async () => {
    const { request, sent } = setUp({ GEOCODING_URL: '' });
    expect((await request('/proxy/geocoding/api?q=a')).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it('does not tell the caller where the upstream is', async () => {
    const { request } = setUp({}, () => {
      throw new Error('getaddrinfo ENOTFOUND geo.test');
    });
    const response = await request('/proxy/geocoding/api?q=a');
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('geo.test');
  });
});

describe('configuration', () => {
  it('rejects mistakes and leaves proxies off by default', () => {
    expect(readConfig({})).toMatchObject({ routingUrl: '', corsOrigins: [], host: '127.0.0.1' });
    expect(() => readConfig({ PORT: 'x' })).toThrow('PORT');
    expect(() => readConfig({ ROUTING_URL: 'file:///etc/passwd' })).toThrow('ROUTING_URL');
    expect(() => readConfig({ CORS_ORIGINS: 'app.test' })).toThrow('CORS_ORIGINS');
  });

  it('counts an IPv6 /64 as one client', () => {
    expect(clientKey('2001:db8:1:2:aaaa::1')).toBe(clientKey('2001:db8:1:2::2'));
    expect(clientKey('2001:db8::1')).not.toBe(clientKey('2001:db9::1'));
    expect(clientKey('::ffff:192.0.2.1')).toBe('192.0.2.1');
  });
});

describe('routing limits', () => {
  const trip = { stops: [DENVER, MOAB] };
  /** A router that never answers, until the request is aborted. */
  function hung(env: Record<string, string> = {}) {
    const signals: AbortSignal[] = [];
    const send = ((_: string, { signal }: RequestInit) =>
      new Promise((_, reject) => {
        signals.push(signal!);
        signal!.addEventListener('abort', () => reject(signal!.reason as Error));
      })) as typeof fetch;
    const config = readConfig({ ROUTING_URL: 'http://router.test', ...env });
    const app = createApp({
      config,
      store: new Store(':memory:', config.maxStorageBytes),
      upstream: new Upstream('test', send),
    });
    const create = async () => {
      const response = await app.request('/api/v1/trips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(trip),
      });
      return (await json<Created>(response)).id;
    };
    return { app, signals, create };
  }

  it('gives up on a trip at the deadline', async () => {
    const { app, signals, create } = hung({ MAX_ROUTING_SECONDS: '1' });
    const response = await app.request(`/api/v1/trips/${await create()}/itinerary`);
    expect(response.status).toBe(504);
    expect(await json(response)).toMatchObject({ error: { code: 'routing-timeout' } });
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
  });

  it('stops routing when the client goes away', async () => {
    const { app, signals, create } = hung();
    const id = await create();
    const client = new AbortController();
    const answer = app.request(`/api/v1/trips/${id}/cost`, { signal: client.signal });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    client.abort();
    expect((await answer).status).toBe(504);
    expect(signals[0].aborted).toBe(true);
  });
});
