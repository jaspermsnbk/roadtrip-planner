import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LngLat } from '../model/geo';
import type { HttpFetch } from './http';
import { decodePolyline6 } from './polyline';
import { ValhallaRoutingProvider } from './valhalla';

/** Recorded from the FOSSGIS Valhalla server: the Golden Gate Bridge into San Francisco. */
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8'));

const json = (body: unknown, status = 200) => Response.json(body, { status });
const provider = (send: HttpFetch) =>
  new ValhallaRoutingProvider({ baseUrl: 'https://router.test/', send });
const point = (lng: number): LngLat => ({ lng, lat: 40 });
const points = (count: number) => Array.from({ length: count }, (_, i) => point(i));
const sent = (init: Parameters<HttpFetch>[1]) => JSON.parse(init.body!);

/** Answers any route request: one 1 km leg between consecutive locations. */
const echoRoute: HttpFetch = async (_url, init) =>
  json({
    trip: {
      legs: sent(init)
        .locations.slice(1)
        .map((to: { lon: number }) => ({
          summary: { length: 1, time: to.lon, has_toll: false },
          shape: '??',
        })),
    },
  });

describe('decodePolyline6', () => {
  it('decodes latitude-first deltas into [lng, lat]', () => {
    // (38.5, -120.2) then (40.7, -120.95), at six decimals.
    expect(decodePolyline6('_izlhA~rlgdF_{geC~ywl@')).toEqual([
      [-120.2, 38.5],
      [-120.95, 40.7],
    ]);
  });

  it('rejects a truncated shape', () => {
    expect(() => decodePolyline6('_izlhA~rlgd')).toThrow('bad route shape');
  });
});

describe('ValhallaRoutingProvider.route', () => {
  const waypoints = [
    { lng: -122.4795, lat: 37.8324 },
    { lng: -122.4486, lat: 37.8024 },
    { lng: -122.3937, lat: 37.7955 },
  ];

  it('maps a recorded response, including the tolled bridge', async () => {
    const send = vi.fn<HttpFetch>(async () => json(fixture('valhalla-route')));
    const route = await provider(send).route({ waypoints });

    const [url, init] = send.mock.calls[0];
    expect(url).toBe('https://router.test/route');
    expect(init.method).toBe('POST');
    expect(sent(init)).toMatchObject({
      costing: 'auto',
      units: 'kilometers',
      locations: [
        { lat: 37.8324, lon: -122.4795 },
        { lat: 37.8024, lon: -122.4486 },
        { lat: 37.7955, lon: -122.3937 },
      ],
    });
    expect(route.legs).toHaveLength(2);
    const [bridge, city] = route.legs;
    expect(bridge.hasTolls).toBe(true);
    expect(bridge.tollDistanceMeters).toBeCloseTo(3606);
    expect(city).toMatchObject({ hasTolls: false, tollDistanceMeters: 0 });
    expect(route.hasTolls).toBe(true);
    expect(route.distanceMeters).toBeCloseTo(bridge.distanceMeters + city.distanceMeters);
    expect(route.durationSeconds).toBeCloseTo(bridge.durationSeconds + city.durationSeconds);
    expect(bridge.geometry[0][0]).toBeCloseTo(-122.48, 2);
    expect(bridge.geometry[0][1]).toBeCloseTo(37.83, 2);
    expect(route.geometry.at(-1)).toEqual(city.geometry.at(-1));
    expect(route.geometry).toHaveLength(bridge.geometry.length + city.geometry.length - 1);
  });

  it('leaves the toll distance unknown when the response cannot tell', async () => {
    const send = async () =>
      json({ trip: { legs: [{ summary: { length: 2, time: 60, has_toll: true }, shape: '' }] } });
    const route = await provider(send).route({ waypoints: points(2) });
    expect(route.legs[0].hasTolls).toBe(true);
    expect(route.legs[0]).not.toHaveProperty('tollDistanceMeters');
  });

  it('returns to the start on a round trip', async () => {
    const route = await provider(echoRoute).route({ waypoints: points(3), roundTrip: true });
    expect(route.legs.map((leg) => leg.durationSeconds)).toEqual([1, 2, 0]);
  });

  it('splits trips with more stops than one request allows', async () => {
    const send = vi.fn(echoRoute);
    const route = await provider(send).route({ waypoints: points(45) });
    expect(send.mock.calls.map(([, init]) => sent(init).locations.length)).toEqual([20, 20, 7]);
    expect(route.legs.map((leg) => leg.durationSeconds)).toEqual(
      points(45)
        .slice(1)
        .map((p) => p.lng),
    );
  });

  it('splits further when the server limit is lower (recorded distance error)', async () => {
    const send = vi.fn<HttpFetch>(async (url, init) =>
      sent(init).locations.length > 2
        ? json(fixture('valhalla-error-distance'), 400)
        : echoRoute(url, init),
    );
    const route = await provider(send).route({ waypoints: points(4) });
    expect(route.legs.map((leg) => leg.durationSeconds)).toEqual([1, 2, 3]);
  });

  it('reports a single leg that exceeds the limit', async () => {
    const send = async () => json(fixture('valhalla-error-distance'), 400);
    await expect(provider(send).route({ waypoints: points(2) })).rejects.toMatchObject({
      code: 'bad-request',
      message: expect.stringContaining('max distance'),
    });
  });

  it('reports unroutable locations as not-found', async () => {
    const send = async () => json({ error_code: 442, error: 'No path could be found' }, 400);
    await expect(provider(send).route({ waypoints: points(2) })).rejects.toMatchObject({
      name: 'ProviderError',
      code: 'not-found',
    });
  });

  it('rejects a malformed response', async () => {
    const send = async () => json({ trip: { legs: [] } });
    await expect(provider(send).route({ waypoints: points(2) })).rejects.toMatchObject({
      code: 'invalid-response',
    });
  });

  it('needs two waypoints', async () => {
    const send = vi.fn(echoRoute);
    await expect(provider(send).route({ waypoints: points(1) })).rejects.toMatchObject({
      code: 'bad-request',
    });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('ValhallaRoutingProvider.matrix', () => {
  it('maps a recorded response to seconds and meters', async () => {
    const send = async () => json(fixture('valhalla-matrix'));
    const result = await provider(send).matrix({ sources: points(1), targets: points(2) });
    expect(result.durationsSeconds).toEqual([[514, 923]]);
    expect(result.distancesMeters[0][0]).toBeCloseTo(7072);
    expect(result.distancesMeters[0][1]).toBeCloseTo(13058);
  });

  it('uses null where there is no route', async () => {
    const send = async () => json({ sources_to_targets: [[{ time: null, distance: null }]] });
    await expect(
      provider(send).matrix({ sources: points(1), targets: points(1) }),
    ).resolves.toEqual({ durationsSeconds: [[null]], distancesMeters: [[null]] });
  });

  it('splits large matrices and reassembles them in order', async () => {
    const send = vi.fn<HttpFetch>(async (_url, init) => {
      const { sources, targets } = sent(init);
      return json({
        sources_to_targets: sources.map((from: { lon: number }) =>
          targets.map((to: { lon: number }) => ({ time: from.lon * 1000 + to.lon, distance: 1 })),
        ),
      });
    });
    const result = await provider(send).matrix({ sources: points(60), targets: points(70) });
    for (const [, init] of send.mock.calls) {
      expect(sent(init).sources.length * sent(init).targets.length).toBeLessThanOrEqual(2500);
    }
    expect(result.durationsSeconds).toEqual(
      points(60).map((from) => points(70).map((to) => from.lng * 1000 + to.lng)),
    );
  });

  it('asks nothing for an empty matrix', async () => {
    const send = vi.fn(echoRoute);
    await expect(provider(send).matrix({ sources: points(2), targets: [] })).resolves.toEqual({
      durationsSeconds: [[], []],
      distancesMeters: [[], []],
    });
    expect(send).not.toHaveBeenCalled();
  });
});
