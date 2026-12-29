import { createStop } from '@roadtrip/core';
import {
  FAKE_PLACES,
  FakeFuelPriceProvider,
  FakeGeocodingProvider,
  FakePoiProvider,
  FakeRoutingProvider,
  FakeTollProvider,
  FakeTrafficProvider,
} from '@roadtrip/core/testing';

const waypoints = FAKE_PLACES.map((place) => createStop(place).location);

describe('fake providers', () => {
  it('routes with one leg per hop, plus one to close a loop', async () => {
    const routing = new FakeRoutingProvider();
    expect((await routing.route({ waypoints })).legs).toHaveLength(2);
    const loop = await routing.route({ waypoints, roundTrip: true });
    expect(loop.legs).toHaveLength(3);
    expect(loop.geometry.at(-1)).toEqual(loop.geometry[0]);
  });

  it('rejects short and aborted requests with typed errors', async () => {
    const routing = new FakeRoutingProvider();
    await expect(routing.route({ waypoints: [] })).rejects.toMatchObject({ code: 'bad-request' });
    await expect(
      routing.route({ waypoints }, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: 'aborted' });
  });

  it('returns matrix, search, price, toll and traffic results', async () => {
    const routing = new FakeRoutingProvider({ hasTolls: true });
    const matrix = await routing.matrix({ sources: waypoints.slice(0, 1), targets: waypoints });
    expect(matrix.durationsSeconds[0]).toHaveLength(3);
    const geocoding = new FakeGeocodingProvider();
    expect((await geocoding.search({ text: 'utah' }))[0].name).toBe('Moab');
    expect((await geocoding.reverse(waypoints[2]))?.name).toBe('Las Vegas');
    expect(
      await new FakePoiProvider().search({ path: [], bufferMeters: 1, categories: [] }),
    ).toEqual({ pois: [], truncated: [], incomplete: false });
    expect((await new FakeFuelPriceProvider().getPrice(waypoints[0])).estimated).toBe(true);
    const route = await routing.route({ waypoints });
    expect((await new FakeTollProvider().estimate(route)).amount).toBe(10);
    const traffic = await new FakeTrafficProvider(2).adjust({
      legs: route.legs,
      departures: route.legs.map(() => ({ date: '2026-01-01', time: '09:00' })),
    });
    expect(traffic.legDurationsSeconds[0]).toBe(route.legs[0].durationSeconds * 2);
  });
});
