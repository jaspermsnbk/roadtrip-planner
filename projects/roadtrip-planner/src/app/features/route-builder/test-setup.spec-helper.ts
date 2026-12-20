import type { Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FakeGeocodingProvider, FakeRoutingProvider } from '@roadtrip/core/testing';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { MapContext } from '../../map/map-context';
import { GEOCODING_PROVIDER } from '../../providers/geocoding.provider';
import { ROUTING_PROVIDER } from '../../providers/routing.provider';
import { provideTheme } from '../../theme/theme';
import { TripStore } from '../trips/trip-store';

/** A real trip store over fresh storage, with fake providers. Used by specs only. */
export async function setUp(...providers: Provider[]) {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  const routing = new FakeRoutingProvider();
  const geocoding = new FakeGeocodingProvider();
  TestBed.configureTestingModule({
    providers: [
      provideTheme(),
      MapContext,
      { provide: ROUTING_PROVIDER, useValue: routing },
      { provide: GEOCODING_PROVIDER, useValue: geocoding },
      ...providers,
    ],
  });
  const store = TestBed.inject(TripStore);
  await store.ready;
  return { store, routing, geocoding };
}

export const DENVER = { name: 'Denver', location: { lng: -104.99, lat: 39.739 } };
export const MOAB = { name: 'Moab', location: { lng: -109.55, lat: 38.573 } };
export const VEGAS = { name: 'Las Vegas', location: { lng: -115.139, lat: 36.17 } };
