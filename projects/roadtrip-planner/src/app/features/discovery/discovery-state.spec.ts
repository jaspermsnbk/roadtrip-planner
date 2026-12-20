import { TestBed } from '@angular/core/testing';
import { ProviderError, type Poi } from '@roadtrip/core';
import { FakePoiProvider } from '@roadtrip/core/testing';
import { POI_PROVIDER } from '../../providers/poi.provider';
import { RouteState } from '../route-builder/route-state';
import { DENVER, MOAB, setUp } from '../route-builder/test-setup.spec-helper';
import { VehicleStore } from '../vehicles/vehicle-store';
import { PAGE_SIZE, DiscoveryState } from './discovery-state';

/** A point a fraction of the way from Denver to Moab, `north` degrees off the line. */
const poi = (id: string, fraction: number, north = 0.01, extra: Partial<Poi> = {}): Poi => ({
  id,
  name: id,
  category: 'viewpoint',
  location: {
    lng: DENVER.location.lng + (MOAB.location.lng - DENVER.location.lng) * fraction,
    lat: DENVER.location.lat + (MOAB.location.lat - DENVER.location.lat) * fraction + north,
  },
  ...extra,
});

async function start(pois: Poi[]) {
  const provider = new FakePoiProvider(pois);
  const search = vi.spyOn(provider, 'search');
  const context = await setUp({ provide: POI_PROVIDER, useValue: provider });
  context.store.addStop(DENVER);
  context.store.addStop(MOAB);
  const route = TestBed.inject(RouteState);
  const state = TestBed.inject(DiscoveryState);
  const matrix = vi.spyOn(context.routing, 'matrix');
  const routed = () => vi.waitFor(() => expect(route.route()).not.toBeNull());
  await routed();
  const names = () => state.results().map((result) => result.poi.name);
  const settled = () =>
    vi.waitFor(() => {
      expect(state.status()).toBe('done');
      expect(state.timingCount()).toBe(0);
    });
  return { ...context, state, search, matrix, routed, names, settled };
}

describe('DiscoveryState', () => {
  it('filters chargers by the electric vehicle and marks an added one to charge at', async () => {
    const charger = (id: string, fraction: number, connectors?: Poi['connectors']) =>
      poi(id, fraction, 0.01, { category: 'charging', ...(connectors ? { connectors } : {}) });
    const { state, store, names, settled } = await start([
      charger('tesla', 0.2, ['nacs']),
      charger('ccs', 0.5, ['ccs', 'chademo']),
      charger('unlisted', 0.8),
    ]);
    TestBed.inject(VehicleStore).save({
      kind: 'electric',
      name: 'EV',
      rangeMiles: 250,
      batteryKwh: 70,
      maxChargeKw: 150,
      connectors: ['ccs'],
    });
    state.categories.set(['charging']);
    await state.find();
    await settled();
    expect(names()).toEqual(['ccs', 'unlisted']);
    expect(state.filteredOut()).toBe(1);

    state.unlistedChargers.set(false);
    await vi.waitFor(() => expect(names()).toEqual(['ccs']));
    state.chargerTypes.set([]);
    await vi.waitFor(() => expect(names()).toEqual(['tesla', 'ccs', 'unlisted']));

    state.add(state.results()[1]);
    expect(store.trip()!.stops[1]).toMatchObject({ name: 'ccs', charge: true });
    expect(store.trip()!.stops[1].refuel).toBeUndefined();
  });

  it('lists places within the detour limit in driving order, with their distances', async () => {
    // At 25 m/s, 11 km off the route adds about a quarter of an hour; 2.2 km, about a minute.
    const { state, store, names, settled } = await start([
      poi('far', 0.5, 0.15),
      poi('late', 0.8, 0.02),
      poi('early', 0.2),
      poi('fuel', 0.3, 0.01, { category: 'fuel' }),
    ]);
    store.updateSettings({ maxDetourMinutes: 10 });
    state.bufferMiles.set('10');
    await state.find();
    await settled();
    expect(names()).toEqual(['early', 'late']);
    expect(state.tooFar()).toBe(0);
    const [early] = state.results();
    expect(early.previousStop).toBe('Denver');
    expect(early.fromPreviousMeters / 1000).toBeGreaterThan(50);
    expect(early.fromPreviousMeters / 1000).toBeLessThan(120);
    expect(early.offsetMeters).toBeLessThan(1500);
    expect(early.detourSeconds).toBeLessThan(600);

    // A looser limit brings the far one into reach without searching again.
    store.updateSettings({ maxDetourMinutes: 60 });
    await vi.waitFor(() => expect(names()).toEqual(['early', 'far', 'late']));
  });

  it('times places against nearby points of the route, not the stops', async () => {
    const { state, matrix, settled } = await start([poi('middle', 0.5)]);
    await state.find();
    await settled();
    const [{ sources, targets }] = matrix.mock.calls[0];
    for (const end of [sources[0], targets.at(-1)!]) {
      expect(Math.abs(end.lng - DENVER.location.lng)).toBeGreaterThan(0.5);
      expect(Math.abs(end.lng - MOAB.location.lng)).toBeGreaterThan(0.5);
    }
    expect(matrix).toHaveBeenCalledTimes(2);
  });

  it('rules places out by distance before routing to them', async () => {
    const { state, store, matrix, settled, names } = await start([poi('off', 0.5, 0.1)]);
    store.updateSettings({ maxDetourMinutes: 5 });
    state.bufferMiles.set('10');
    await state.find();
    await settled();
    expect(names()).toEqual([]);
    expect(matrix).not.toHaveBeenCalled();
  });

  it('inserts an added place in its leg, with its website, and keeps the results', async () => {
    const { state, store, names, settled, routed, search } = await start([
      poi('first', 0.3, 0.01, { website: 'https://first.example/' }),
      poi('second', 0.7),
    ]);
    await state.find();
    await settled();
    state.add(state.results()[0]);
    expect(store.trip()!.stops.map((stop) => stop.name)).toEqual(['Denver', 'first', 'Moab']);
    expect(store.trip()!.stops[1].links.map((link) => link.url)).toEqual([
      'https://first.example/',
    ]);
    // The list stays while the route is recalculated, but nothing can be placed in it yet.
    expect(names()).toEqual(['first', 'second']);
    expect(state.canAdd()).toBe(false);
    await routed();
    await settled();
    expect(state.results().map((result) => result.added)).toEqual([true, false]);
    expect(state.results()[1].previousStop).toBe('first');
    expect(state.routeChanged()).toBe(false);
    state.add(state.results()[1]);
    expect(store.trip()!.stops.map((stop) => stop.name)).toEqual([
      'Denver',
      'first',
      'second',
      'Moab',
    ]);
    expect(search).toHaveBeenCalledOnce();
  });

  it('pages through many places, and filters by the chosen categories', async () => {
    const many = Array.from({ length: PAGE_SIZE + 5 }, (_, i) => poi(`p${i}`, (i + 1) / 40));
    const { state, settled } = await start(many);
    await state.find();
    await settled();
    expect(state.results()).toHaveLength(PAGE_SIZE);
    expect(state.hasMore()).toBe(true);
    state.showMore();
    await vi.waitFor(() => expect(state.results()).toHaveLength(PAGE_SIZE + 5));
    expect(state.hasMore()).toBe(false);

    state.categories.set(['fuel']);
    expect(state.results()).toEqual([]);
    expect(state.unsearched()).toEqual(['fuel']);
  });

  it('reports a failed search, and failed detour times that can be retried', async () => {
    const { state, search, matrix, settled, names } = await start([poi('one', 0.5)]);
    search.mockRejectedValueOnce(new ProviderError('rate-limited', '429'));
    await state.find();
    expect(state.status()).toBe('error');
    expect(state.error()).toContain('busy');

    matrix.mockRejectedValueOnce(new ProviderError('network', 'down'));
    await state.find();
    await vi.waitFor(() => expect(state.timingError()).toBe(true));
    expect(names()).toEqual(['one']);
    expect(state.results()[0].detourSeconds).toBeUndefined();
    state.retryTiming();
    await settled();
    await vi.waitFor(() => expect(state.results()[0].detourSeconds).toBeDefined());
  });

  it('passes on what the search could not cover', async () => {
    const { state, search, settled, names } = await start([poi('one', 0.5)]);
    search.mockResolvedValueOnce({
      pois: [poi('one', 0.5)],
      truncated: ['food'],
      incomplete: true,
    });
    await state.find();
    await settled();
    expect(names()).toEqual(['one']);
    expect(state.truncated()).toEqual(['food']);
    expect(state.incomplete()).toBe(true);
    expect(state.searchedMiles()).toBe(3);
  });

  it('does not measure the places again when only a note changes', async () => {
    const { state, store, settled } = await start([poi('one', 0.5)]);
    await state.find();
    await settled();
    const { leave } = state.results()[0];
    store.updateStop(store.trip()!.stops[0].id, { note: 'Fill up here' });
    expect(state.results()[0].leave).toBe(leave);
    store.updateStop(store.trip()!.stops[0].id, { name: 'Home' });
    expect(state.results()[0].previousStop).toBe('Home');
  });

  it('forgets the results when another trip is opened', async () => {
    const { state, store, settled, names } = await start([poi('one', 0.5)]);
    await state.find();
    await settled();
    await store.createTrip();
    await vi.waitFor(() => expect(state.status()).toBe('idle'));
    expect(names()).toEqual([]);
  });
});
