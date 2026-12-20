import {
  DEFAULT_TRIP_SETTINGS,
  createId,
  createStop,
  createTrip,
  fromPosition,
  haversineMeters,
  isWebUrl,
  toPosition,
} from '@roadtrip/core';

describe('model', () => {
  it('creates a JSON-serializable trip with defaults and overrides', () => {
    const stop = createStop({ name: 'Moab', location: { lng: -109.55, lat: 38.57 } });
    const trip = createTrip({
      now: '2026-01-01T00:00:00Z',
      stops: [stop],
      settings: { ...DEFAULT_TRIP_SETTINGS, travelers: 3 },
    });
    expect(trip.settings.travelers).toBe(3);
    expect(trip.updatedAt).toBe(trip.createdAt);
    expect(JSON.parse(JSON.stringify(trip))).toEqual(trip);
  });

  it('fills partial settings and ignores explicit undefined', () => {
    const trip = createTrip({
      now: '2026-01-01T00:00:00Z',
      id: undefined,
      name: undefined,
      settings: { travelers: 2, mpg: undefined },
    });
    expect(trip.id).toBeTruthy();
    expect(trip.name).toBe('Untitled trip');
    expect(trip.settings).toEqual({ ...DEFAULT_TRIP_SETTINGS, travelers: 2 });
    const stop = createStop({ name: 'A', location: { lng: 0, lat: 0 }, note: undefined });
    expect(stop.note).toBe('');
  });

  it('creates distinct ids', () => {
    expect(new Set(Array.from({ length: 100 }, createId)).size).toBe(100);
  });

  it('measures great-circle distance', () => {
    const km = haversineMeters({ lng: 0, lat: 0 }, { lng: 1, lat: 0 }) / 1000;
    expect(km).toBeCloseTo(111.19, 1);
  });

  it('round-trips positions', () => {
    const point = { lng: 1, lat: 2 };
    expect(fromPosition(toPosition(point))).toEqual(point);
  });

  it('accepts only http and https links', () => {
    expect(isWebUrl('https://example.com/a')).toBe(true);
    expect(isWebUrl('http://example.com')).toBe(true);
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'example.com', '']) {
      expect(isWebUrl(bad)).toBe(false);
    }
  });
});
