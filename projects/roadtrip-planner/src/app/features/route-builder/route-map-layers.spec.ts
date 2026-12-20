import { TestBed } from '@angular/core/testing';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { MapContext } from '../../map/map-context';
import { RouteMapLayers } from './route-map-layers';
import { RouteState } from './route-state';
import { DENVER, MOAB, VEGAS, setUp } from './test-setup.spec-helper';

function fakeMap() {
  const handlers = new Map<string, (event: unknown) => void>();
  const visible = { value: (_: [number, number]) => false };
  return {
    visible,
    handlers,
    on: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
    off: (type: string) => handlers.delete(type),
    getBounds: () => ({ contains: (point: [number, number]) => visible.value(point) }),
    getZoom: () => 6,
    fitBounds: vi.fn(),
    panTo: vi.fn(),
    isMoving: () => false,
  };
}

const click = (
  lng: number,
  lat: number,
  detail = 1,
  target = document.createElement('canvas'),
) => ({
  lngLat: { lng, lat },
  originalEvent: { detail, target },
  defaultPrevented: false,
});

async function start() {
  // The real template needs a live MapLibre map.
  TestBed.overrideComponent(RouteMapLayers, { set: { template: '', imports: [] } });
  const context = await setUp();
  const map = fakeMap();
  TestBed.inject(MapContext).set(map as unknown as MapLibreMap);
  const fixture = TestBed.createComponent(RouteMapLayers);
  await fixture.whenStable();
  const send = (type: string, event?: unknown) => map.handlers.get(type)!(event);
  const stops = () => context.store.trip()!.stops;
  return { ...context, map, fixture, send, stops };
}

describe('RouteMapLayers', () => {
  it('adds a named stop where the map is clicked, and follows it', async () => {
    const { send, stops, map, fixture } = await start();
    // One world east of Moab.
    send('click', click(-109.55 + 360, 38.573));
    await vi.waitFor(() => expect(stops()[0]?.name).toBe('Moab'));
    expect(stops()[0].location.lng).toBeCloseTo(-109.55);
    await fixture.whenStable();
    expect(map.panTo).toHaveBeenCalled();
  });

  it('keeps coordinates as the name when the lookup fails', async () => {
    const { send, stops, geocoding } = await start();
    vi.spyOn(geocoding, 'reverse').mockRejectedValue(new Error('down'));
    send('click', click(-100, 40));
    await vi.waitFor(() => expect(stops()).toHaveLength(1));
    expect(stops()[0].name).toBe('40.0000, -100.0000');
  });

  it('pans to a selected stop that is out of sight', async () => {
    const { store, map, fixture } = await start();
    const id = store.addStop(MOAB);
    await fixture.whenStable();
    TestBed.inject(RouteState).selectStop(id);
    await fixture.whenStable();
    expect(map.panTo).toHaveBeenCalledWith([MOAB.location.lng, MOAB.location.lat]);
  });

  it('moves only for a new stop out of sight once the trip is open', async () => {
    const { store, map, fixture } = await start();
    const moves = () => map.fitBounds.mock.calls.length + map.panTo.mock.calls.length;
    // Denver is in view, Las Vegas is not.
    map.visible.value = ([lng]) => lng > -110;
    const vegas = store.addStop(VEGAS);
    await fixture.whenStable();
    map.fitBounds.mockClear();
    map.panTo.mockClear();

    const denver = store.addStop(DENVER);
    await fixture.whenStable();
    store.moveStop(denver, 0);
    await fixture.whenStable();
    store.removeStop(denver);
    await fixture.whenStable();
    store.updateStop(vegas, { location: MOAB.location });
    await fixture.whenStable();
    expect(moves()).toBe(0);

    map.visible.value = () => false;
    store.addStop(MOAB);
    await fixture.whenStable();
    expect(map.panTo).toHaveBeenCalledExactlyOnceWith([MOAB.location.lng, MOAB.location.lat]);
    expect(map.fitBounds).not.toHaveBeenCalled();
  });

  it('frames a trip again when it is reopened', async () => {
    const { store, map, fixture } = await start();
    const first = store.trip()!.id;
    store.addStop(DENVER);
    store.addStop(MOAB);
    await fixture.whenStable();
    await store.createTrip();
    await fixture.whenStable();
    map.visible.value = () => true;
    map.fitBounds.mockClear();
    await store.openTrip(first);
    await fixture.whenStable();
    expect(map.fitBounds).toHaveBeenCalledOnce();
  });

  it('adds no stop for a click that a later listener claims', async () => {
    const { send, stops } = await start();
    const event = click(1, 1);
    send('click', event);
    // As `preventDefault` in a layer listener registered after this one.
    event.defaultPrevented = true;
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(stops()).toHaveLength(0);
  });

  it('ignores double-clicks and clicks on a marker', async () => {
    const { send, stops } = await start();
    const marker = document.createElement('div');
    marker.className = 'maplibregl-marker';
    send('click', click(1, 1, 1, marker as unknown as HTMLCanvasElement));
    send('click', click(2, 2));
    send('click', click(2, 2, 2));
    send('dblclick');
    send('click', click(3, 3));
    send('dblclick');
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(stops()).toHaveLength(0);
  });
});
