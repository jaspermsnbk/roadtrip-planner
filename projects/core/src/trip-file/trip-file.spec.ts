import {
  MAX_TRIP_FILE_BYTES,
  TripDataError,
  createStop,
  createTrip,
  parseBackupFile,
  parseTrip,
  parseTripFile,
  serializeTripFile,
  serializeTripsFile,
} from '@roadtrip/core';

const trip = createTrip({
  now: '2026-01-01T00:00:00Z',
  name: 'Utah',
  settings: { departureDate: '2026-05-01', fuelPricePerGallon: 3.5 },
  stops: [
    createStop({
      name: 'Moab',
      location: { lng: -109.55, lat: 38.57 },
      links: [{ id: 'l1', url: 'https://example.com', title: 'Site' }],
      costs: [{ id: 'c1', category: 'lodging', amount: 90 }],
    }),
  ],
});
const now = '2026-02-01T00:00:00.000Z';
const stop = trip.stops[0];

describe('trip file', () => {
  it('round-trips a trip in a versioned envelope', () => {
    const content = serializeTripFile(trip, now);
    expect(JSON.parse(content)).toMatchObject({ version: 1, exportedAt: now });
    expect(parseTripFile(content)).toEqual(trip);
  });

  it('refuses to write a file too large to import, counting bytes', () => {
    // Under the limit in characters, over it in UTF-8 bytes.
    const stops = Array.from({ length: 200 }, () =>
      createStop({ name: 'A', location: { lng: 0, lat: 0 }, note: '€'.repeat(20_000) }),
    );
    expect(() => serializeTripFile({ ...trip, stops }, now)).toThrow(/too large to export/);
  });

  it('drops unknown fields', () => {
    const parsed = parseTrip({ ...trip, extra: 1, stops: [{ ...stop, html: '<b>' }] });
    expect(parsed).toEqual(trip);
  });

  it.each([
    ['not JSON', '{', /not valid JSON/],
    ['another JSON file', '{"a":1}', /not a Road Trip Planner/],
    ['null', 'null', /not a Road Trip Planner/],
    [
      'a newer envelope',
      JSON.stringify({ format: 'roadtrip-planner/trip', version: 2 }),
      /version is not supported/,
    ],
    ['an oversized file', ' '.repeat(MAX_TRIP_FILE_BYTES + 1), /too large/],
  ])('rejects %s', (_, content, message) => {
    expect(() => parseTripFile(content)).toThrow(message);
    expect(() => parseTripFile(content)).toThrow(TripDataError);
  });

  it.each([
    ['newer schema', { schemaVersion: 2 }],
    ['missing stops', { stops: undefined }],
    ['blank name', { name: ' ' }],
    ['long name', { name: 'x'.repeat(201) }],
    ['bad id', { id: '__proto__' }],
    ['bad timestamp', { createdAt: 'yesterday' }],
    ['duplicate stop ids', { stops: [stop, stop] }],
    ['latitude out of range', { stops: [{ ...stop, location: { lng: 0, lat: 91 } }] }],
    ['fractional minutes', { stops: [{ ...stop, visitMinutes: 1.5 }] }],
    ['long note', { stops: [{ ...stop, note: 'x'.repeat(20_001) }] }],
    ['unknown cost category', { stops: [{ ...stop, costs: [{ id: 'c', category: 'x' }] }] }],
    ['zero mpg', { settings: { ...trip.settings, mpg: 0 } }],
    ['infinite travelers', { settings: { ...trip.settings, travelers: Infinity } }],
    ['impossible date', { settings: { ...trip.settings, departureDate: '2026-02-30' } }],
    ['bad time', { settings: { ...trip.settings, dayStartTime: '25:00' } }],
  ])('rejects %s', (_, change) => {
    const content = JSON.stringify({
      format: 'roadtrip-planner/trip',
      version: 1,
      trip: { ...trip, ...change },
    });
    expect(() => parseTripFile(content)).toThrow(TripDataError);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'file:///etc/passwd',
    'http:relative',
    ' https://example.com',
    `https://example.com/${'x'.repeat(2048)}`,
  ])('rejects the link %s', (url) => {
    const bad = { ...trip, stops: [{ ...stop, links: [{ id: 'l', url }] }] };
    expect(() => parseTrip(bad)).toThrow(/url/);
  });

  it('puts no cap on the number of stops', () => {
    const stops = Array.from({ length: 2000 }, () =>
      createStop({ name: 'A', location: { lng: 0, lat: 0 } }),
    );
    expect(parseTripFile(serializeTripFile({ ...trip, stops }, now)).stops).toHaveLength(2000);
  });
});

describe('a file of several trips', () => {
  const other = { ...trip, id: 'other', name: 'Coast' };

  it('round-trips, and also reads the file of one trip', () => {
    expect(parseBackupFile(serializeTripsFile([trip, other], now))).toEqual([trip, other]);
    expect(parseBackupFile(serializeTripFile(trip, now))).toEqual([trip]);
    expect(parseBackupFile(serializeTripsFile([], now))).toEqual([]);
  });

  it('is refused whole when one trip in it is not valid', () => {
    const file = JSON.parse(serializeTripsFile([trip, other], now));
    file.trips[1] = { name: 'broken' };
    expect(() => parseBackupFile(JSON.stringify(file))).toThrow(TripDataError);
    expect(() => parseBackupFile(JSON.stringify({ ...file, version: 2 }))).toThrow('not supported');
  });
});
