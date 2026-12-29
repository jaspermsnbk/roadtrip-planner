import type { RouteLeg } from '../model/route';
import type { HttpFetch } from './http';
import { TOMTOM_MAX_POINTS, TomTomTrafficProvider } from './tomtom';
import type { TrafficRequest } from './types';

/** Cut down from the response format in TomTom's Calculate Route documentation. */
const RESPONSE = {
  formatVersion: '0.0.12',
  routes: [
    {
      summary: {
        lengthInMeters: 1147,
        travelTimeInSeconds: 160,
        trafficDelayInSeconds: 0,
        noTrafficTravelTimeInSeconds: 120,
        historicTrafficTravelTimeInSeconds: 157,
        liveTrafficIncidentsTravelTimeInSeconds: 161,
      },
    },
  ],
};

const leg: RouteLeg = {
  distanceMeters: 1147,
  durationSeconds: 120,
  geometry: [
    [13.4, 52.5],
    [13.45, 52.55],
    [13.5, 52.6],
  ],
  hasTolls: false,
};

const request: TrafficRequest = {
  legs: [leg, leg],
  departures: [
    { date: '2027-05-07', time: '09:00' },
    { date: '2027-05-08', time: '17:30' },
  ],
};

function fake(status = 200, body: unknown = RESPONSE) {
  const send = vi.fn<HttpFetch>(async () => ({
    ok: status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
  }));
  return { send, provider: new TomTomTrafficProvider({ apiKey: 'k&y', send }) };
}

describe('TomTomTrafficProvider', () => {
  it('asks for historic times along the planned road, one leg at a time', async () => {
    const { send, provider } = fake();

    await expect(provider.adjust(request)).resolves.toEqual({
      legDurationsSeconds: [157, 157],
      estimated: true,
      source: 'TomTom typical traffic',
    });

    expect(send).toHaveBeenCalledTimes(2);
    const [url, init] = send.mock.calls[1];
    const { origin, pathname, searchParams } = new URL(url);
    expect(origin).toBe('https://api.tomtom.com');
    expect(decodeURIComponent(pathname)).toBe('/routing/1/calculateRoute/52.5,13.4:52.6,13.5/json');
    expect(searchParams.get('key')).toBe('k&y');
    expect(searchParams.get('departAt')).toBe('2027-05-08T17:30:00');
    expect(searchParams.get('traffic')).toBe('false');
    expect(searchParams.get('computeTravelTimeFor')).toBe('all');
    expect(JSON.parse(init.body!).supportingPoints).toHaveLength(3);
  });

  it('thins a long line, keeping its ends', async () => {
    const { send, provider } = fake();
    const geometry = Array.from({ length: 9000 }, (_, i) => [i / 1000, 50] as const);

    await provider.adjust({
      legs: [{ ...leg, geometry }],
      departures: request.departures.slice(0, 1),
    });

    const points = JSON.parse(send.mock.calls[0][1].body!).supportingPoints;
    expect(points).toHaveLength(TOMTOM_MAX_POINTS);
    expect(points[0].longitude).toBe(0);
    expect(points.at(-1).longitude).toBe(8.999);
  });

  it('sends nothing without a date, which would mean live traffic', async () => {
    const { send, provider } = fake();

    await expect(
      provider.adjust({ legs: [leg], departures: [{ date: null, time: '09:00' }] }),
    ).rejects.toMatchObject({ code: 'bad-request' });
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects a refused key or a response without the figure, never naming the key', async () => {
    const refused = fake(403, { detailedError: { code: 'Forbidden' } }).provider;
    await expect(refused.adjust(request)).rejects.toMatchObject({
      code: 'bad-request',
      message: 'HTTP 403',
    });
    await expect(fake(200, { routes: [] }).provider.adjust(request)).rejects.toMatchObject({
      code: 'invalid-response',
    });
  });
});
