import type { LngLat } from './geo';
import { DEFAULT_TRIP_SETTINGS, TRIP_SCHEMA_VERSION, type Stop, type Trip } from './trip';

/** Random id. Unlike `crypto.randomUUID`, also works on plain-http self-hosted pages. */
export function createId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createStop(init: { name: string; location: LngLat } & Partial<Stop>): Stop {
  return {
    id: createId(),
    overnight: false,
    note: '',
    visitMinutes: 0,
    links: [],
    costs: [],
    ...init,
  };
}

/** `now` is passed in (ISO 8601) so results are reproducible. */
export function createTrip(init: { now: string } & Partial<Trip>): Trip {
  const { now, settings, ...rest } = init;
  return {
    schemaVersion: TRIP_SCHEMA_VERSION,
    id: createId(),
    name: 'Untitled trip',
    stops: [],
    createdAt: now,
    updatedAt: now,
    ...rest,
    settings: { ...DEFAULT_TRIP_SETTINGS, ...settings },
  };
}
