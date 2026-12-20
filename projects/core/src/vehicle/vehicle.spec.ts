import { createStop, createTrip, type RouteLeg, type Stop } from '../model';
import { parseStop, parseTripFile, serializeTripFile } from '../trip-file';
import {
  estimateChargeMinutes,
  MAX_REFUEL_SUGGESTIONS,
  parseVehicle,
  planRefuels,
  refillRangeMeters,
  vehicleRangeMeters,
  type ElectricVehicle,
  type Vehicle,
} from '.';

const MILE = 1609.344;

const vehicle: Vehicle = { id: 'a', kind: 'fuel', name: 'Wagon', mpg: 30, tankGallons: 10 };

/** Legs along the equator, a degree of longitude each, of the given lengths. */
function plan(
  miles: number[],
  options: { refuel?: number[]; roundTrip?: boolean; refill?: number } = {},
) {
  const { refuel = [], roundTrip = false, refill = 300 } = options;
  const count = roundTrip ? miles.length : miles.length + 1;
  const stops: Stop[] = Array.from({ length: count }, (_, i) =>
    createStop({
      name: `Stop ${i}`,
      location: { lng: i, lat: 0 },
      ...(refuel.includes(i) ? { refuel: true } : {}),
    }),
  );
  const legs: RouteLeg[] = miles.map((length, i) => ({
    distanceMeters: length * MILE,
    durationSeconds: length * 60,
    geometry: [
      [i, 0],
      [i + 1, 0],
    ],
    hasTolls: false,
  }));
  return planRefuels({
    stops,
    legs,
    settings: { roundTrip },
    rangeMeters: 300 * MILE,
    refillRangeMeters: refill * MILE,
  });
}

const car: ElectricVehicle = {
  id: 'e',
  kind: 'electric',
  name: 'EV',
  rangeMiles: 300,
  batteryKwh: 75,
  maxChargeKw: 150,
  connectors: ['ccs'],
};

const miles = (result: ReturnType<typeof plan>) =>
  result.suggestions.map((s) => Math.round(s.distanceMeters / MILE));

describe('vehicleRangeMeters', () => {
  it('is mpg times tank size', () => {
    expect(vehicleRangeMeters(vehicle)).toBeCloseTo(300 * MILE);
  });
});

describe('electric vehicles', () => {
  it('has the stated range, and less after charging on the way', () => {
    expect(vehicleRangeMeters(car)).toBeCloseTo(300 * MILE);
    expect(refillRangeMeters(car)).toBeCloseTo(240 * MILE);
    expect(refillRangeMeters(vehicle)).toBeCloseTo(vehicleRangeMeters(vehicle));
  });

  it('estimates the time to charge to 80%', () => {
    // 10% to 80% of 75 kWh is 52.5 kWh, at an average 97.5 kW.
    expect(estimateChargeMinutes(car, 30 * MILE)).toBe(33);
    expect(estimateChargeMinutes(car, 270 * MILE)).toBe(0);
  });

  it('is parsed, with its connectors in a fixed order', () => {
    expect(parseVehicle({ ...car, connectors: ['nacs', 'ccs', 'ccs'], extra: 1 })).toEqual({
      ...car,
      connectors: ['ccs', 'nacs'],
    });
  });

  it('counts only the refill range after each charge', () => {
    const result = plan([700], { refill: 240 });
    // Full 300 first (stop at 270), then 240 a time (every 216).
    expect(miles(result)).toEqual([270, 486]);
    expect(result.suggestions.map((s) => Math.round(s.remainingMeters / MILE))).toEqual([30, 24]);
  });

  it('reports what is left on reaching a stop marked to charge, and keeps a higher level', () => {
    const early = plan([20, 250], { refuel: [1], refill: 240 });
    expect(Math.round(early.marked[0].remainingMeters / MILE)).toBe(280);
    // Still 280, not cut down to 240.
    expect(early.suggestions).toEqual([]);
    const late = plan([200, 240], { refuel: [1], refill: 240 });
    expect(late.marked.map((m) => m.stopIndex)).toEqual([1]);
    expect(miles(late)).toEqual([416]);
  });
});

describe('planRefuels', () => {
  it('suggests nothing within range', () => {
    expect(plan([100, 180])).toEqual({
      longLegs: [],
      marked: [],
      suggestions: [],
      truncated: false,
    });
  });

  it('flags a leg longer than the range and suggests stops along it', () => {
    const result = plan([700]);
    expect(result.longLegs).toEqual([0]);
    expect(miles(result)).toEqual([270, 540]);
    expect(result.suggestions[0].legIndex).toBe(0);
    expect(result.suggestions[0].location.lng).toBeCloseTo(270 / 700, 3);
  });

  it('adds up legs that are each within range', () => {
    const result = plan([200, 200]);
    expect(result.longLegs).toEqual([]);
    expect(miles(result)).toEqual([270]);
    expect(result.suggestions[0].legIndex).toBe(1);
    expect(result.suggestions[0].location.lng).toBeCloseTo(1 + 70 / 200, 3);
  });

  it('suggests filling up at a stop reached with little left, before driving on', () => {
    const result = plan([280, 100]);
    expect(miles(result)).toEqual([280]);
    expect(result.suggestions[0]).toMatchObject({
      atStop: true,
      legIndex: 1,
      location: { lng: 1, lat: 0 },
    });
  });

  it('counts a point just past a stop as at it, but not one farther on', () => {
    expect(plan([269.8, 100]).suggestions[0]).toMatchObject({ atStop: true, legIndex: 1 });
    expect(plan([260, 100]).suggestions[0]).toMatchObject({ atStop: false, legIndex: 1 });
    expect(plan([700]).suggestions.map((s) => s.atStop)).toEqual([false, false]);
  });

  it('starts the range again at a stop marked refuel', () => {
    expect(miles(plan([200, 200], { refuel: [1] }))).toEqual([]);
  });

  it('counts the drive back on a loop', () => {
    expect(miles(plan([200, 200], { roundTrip: true }))).toEqual([270]);
  });

  it('is quiet after a suggested stop is added, even if its new route is a little longer', () => {
    expect(miles(plan([272, 130], { refuel: [1] }))).toEqual([]);
  });

  it('bounds the number of suggestions', () => {
    const result = plan([100_000]);
    expect(result.suggestions).toHaveLength(MAX_REFUEL_SUGGESTIONS);
    expect(result.truncated).toBe(true);
  });

  it('is empty when the legs do not match the stops or the range is unknown', () => {
    const stops = [createStop({ name: 'A', location: { lng: 0, lat: 0 } })];
    const settings = { roundTrip: false };
    expect(planRefuels({ stops, legs: [], settings, rangeMeters: 1 }).suggestions).toEqual([]);
  });
});

describe('parseVehicle', () => {
  it('keeps only the known fields', () => {
    expect(parseVehicle({ ...vehicle, extra: 1 })).toEqual(vehicle);
  });

  it.each([
    null,
    { ...vehicle, kind: 'electric' },
    { ...vehicle, kind: 'hydrogen' },
    { ...car, connectors: [] },
    { ...car, connectors: ['ccs', 'plug'] },
    { ...car, rangeMiles: 0 },
    { ...car, batteryKwh: '60' },
    { ...vehicle, id: '' },
    { ...vehicle, name: '  ' },
    { ...vehicle, mpg: 0 },
    { ...vehicle, tankGallons: '10' },
    { ...vehicle, tankGallons: 1001 },
  ])('rejects %j', (value) => {
    expect(() => parseVehicle(value)).toThrow('vehicle');
  });
});

describe('Stop.refuel and Stop.charge', () => {
  const stop = createStop({ name: 'A', location: { lng: 0, lat: 0 } });
  const now = '2026-01-01T00:00:00Z';

  it('is optional, so that trips saved before it still load', () => {
    expect(parseStop(stop)).not.toHaveProperty('refuel');
    expect(parseStop(stop)).not.toHaveProperty('charge');
  });

  it('survives a trip file', () => {
    const trip = createTrip({ now, stops: [{ ...stop, refuel: true, charge: false }] });
    const [read] = parseTripFile(serializeTripFile(trip, now)).stops;
    expect(read).toMatchObject({ refuel: true, charge: false });
  });

  it('must be true or false', () => {
    expect(() => parseStop({ ...stop, refuel: 'yes' })).toThrow('refuel');
    expect(() => parseStop({ ...stop, charge: 1 })).toThrow('charge');
  });
});
