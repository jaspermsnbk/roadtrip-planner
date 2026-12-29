import { TestBed } from '@angular/core/testing';
import { ProviderError, type RouteRequest } from '@roadtrip/core';
import { SavedRoutes } from '../offline/saved-routes';
import { RouteState } from './route-state';
import { DENVER, MOAB, VEGAS, setUp } from './test-setup.spec-helper';

async function start() {
  const context = await setUp();
  const route = vi.spyOn(context.routing, 'route');
  const state = TestBed.inject(RouteState);
  const settled = (status: string) => vi.waitFor(() => expect(state.status()).toBe(status));
  return { ...context, route, state, settled };
}

const lastRequest = (route: { mock: { calls: unknown[][] } }) =>
  route.mock.calls.at(-1)![0] as RouteRequest;

describe('RouteState', () => {
  it('routes once there are two stops, and again when they move, reorder or loop', async () => {
    const { store, route, state, settled } = await start();
    store.addStop(DENVER);
    expect(state.status()).toBe('idle');
    expect(state.route()).toBeNull();

    store.addStop(MOAB);
    store.addStop(VEGAS);
    expect(state.status()).toBe('loading');
    await settled('ready');
    // A burst of edits makes one request.
    expect(route).toHaveBeenCalledTimes(1);
    expect(state.route()!.legs).toHaveLength(2);
    // The map reads this throughout.
    expect(state.drawnRoute()).toBe(state.route());

    store.moveStop(store.trip()!.stops[2].id, 0);
    expect(state.route()).toBeNull();
    // The old line stays on the map while the new one loads.
    expect(state.drawnRoute()).not.toBeNull();
    await settled('ready');
    expect(lastRequest(route).waypoints[0]).toEqual(VEGAS.location);

    store.updateSettings({ roundTrip: true });
    await settled('ready');
    expect(state.route()!.legs).toHaveLength(3);

    store.removeStop(store.trip()!.stops[0].id);
    store.removeStop(store.trip()!.stops[0].id);
    expect(state.status()).toBe('idle');
    expect(state.drawnRoute()).toBeNull();
  });

  it('does not re-route for edits that leave the path alone', async () => {
    const { store, route, state, settled } = await start();
    const id = store.addStop(DENVER);
    store.addStop(MOAB);
    await settled('ready');
    store.updateStop(id, { note: 'Fill up', name: 'Mile High' });
    store.updateSettings({ mpg: 30 });
    expect(state.status()).toBe('ready');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(route).toHaveBeenCalledTimes(1);
  });

  it('cancels a request that the next edit makes stale', async () => {
    const { store, route, routing, state, settled } = await start();
    const signals: AbortSignal[] = [];
    const real = Object.getPrototypeOf(routing).route.bind(routing) as typeof routing.route;
    route.mockImplementationOnce((_, options) => {
      signals.push(options!.signal!);
      return new Promise(() => undefined);
    });
    route.mockImplementation(real);
    store.addStop(DENVER);
    store.addStop(MOAB);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    store.addStop(VEGAS);
    await settled('ready');
    expect(signals[0].aborted).toBe(true);
    expect(state.route()!.legs).toHaveLength(2);
  });

  it('explains a failure and can retry it', async () => {
    const { store, route, state, settled } = await start();
    route.mockRejectedValueOnce(new ProviderError('network', 'down'));
    store.addStop(DENVER);
    store.addStop(MOAB);
    await settled('error');
    expect(state.error()).toContain('could not be reached');
    expect(state.route()).toBeNull();

    state.retry();
    await settled('ready');
    expect(state.error()).toBeNull();
  });

  it('uses the route it saved when the router cannot be reached', async () => {
    const { store, route, state, settled } = await start();
    const saved = TestBed.inject(SavedRoutes);
    const kept = { legs: [], distanceMeters: 1, durationSeconds: 2, geometry: [], hasTolls: false };
    const load = vi.spyOn(saved, 'load').mockResolvedValue(kept);
    route.mockRejectedValue(new ProviderError('network', 'down'));
    store.addStop(DENVER);
    store.addStop(MOAB);
    await settled('ready');
    expect(state.route()).toBe(kept);
    expect(load).toHaveBeenCalledWith(store.trip()!.id, expect.any(String));

    // Other failures are the router's answer, and are shown.
    route.mockRejectedValue(new ProviderError('not-found', 'no road'));
    store.addStop(VEGAS);
    await settled('error');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('follows the open trip', async () => {
    const { store, state, settled } = await start();
    const first = store.trip()!.id;
    store.addStop(DENVER);
    store.addStop(MOAB);
    await settled('ready');
    await store.createTrip();
    expect(state.route()).toBeNull();
    expect(state.status()).toBe('idle');
    await store.openTrip(first);
    await settled('ready');
    expect(state.route()!.legs).toHaveLength(1);
  });

  it('forgets a selected stop that is gone', async () => {
    const { store, state } = await start();
    const id = store.addStop(DENVER);
    state.selectStop(id);
    expect(state.selectedStop()?.name).toBe('Denver');
    store.removeStop(id);
    expect(state.selectedStopId()).toBeNull();
  });
});
