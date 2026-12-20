import {
  DEFAULT_TRIP_SETTINGS,
  OVERNIGHT_GRACE_SECONDS,
  createStop,
  dayWaypoints,
  locateDriveTime,
  nearestRoutePoint,
  pointAlongLeg,
  scheduleTrip,
  type RouteLeg,
  type ScheduleSettings,
  type Stop,
} from '@roadtrip/core';

const HOUR = 3600;

/** Stops along the equator, one degree of longitude per hour of driving, 100 km an hour. */
function trip(
  hours: number[],
  stopsAt: Partial<Stop>[] = [],
  settings: Partial<ScheduleSettings> = {},
) {
  const all = { ...DEFAULT_TRIP_SETTINGS, ...settings };
  const count = all.roundTrip ? hours.length : hours.length + 1;
  let lng = 0;
  const stops = Array.from({ length: count }, (_, i) => {
    const stop = createStop({ name: `S${i}`, location: { lng, lat: 0 }, ...stopsAt[i] });
    lng += hours[i] ?? 0;
    return stop;
  });
  const legs: RouteLeg[] = hours.map((h, i) => {
    const from = stops[i].location.lng;
    const to = stops[(i + 1) % count].location.lng;
    return {
      distanceMeters: h * 100_000,
      durationSeconds: h * HOUR,
      geometry: [
        [from, 0],
        [to, 0],
      ],
      hasTolls: false,
    };
  });
  return { stops, legs, settings: all };
}

const run = (...args: Parameters<typeof trip>) => scheduleTrip(trip(...args)).days;
const hoursOf = (days: ReturnType<typeof run>) =>
  days.map((day) => Math.round((day.driveSeconds / HOUR) * 1000) / 1000);

describe('scheduleTrip', () => {
  it('has no days without a route', () => {
    expect(run([])).toEqual([]);
    const input = trip([1, 2]);
    expect(scheduleTrip({ ...input, legs: input.legs.slice(1) }).days).toEqual([]);
  });

  it('keeps a short trip to one day, with arrival after visits', () => {
    const [day, ...rest] = run([2, 3], [{ visitMinutes: 30 }, { visitMinutes: 60 }]);
    expect(rest).toEqual([]);
    expect(day.startMinutes).toBe(9 * 60 + 30);
    expect(day.arrivalMinutes).toBe((9 + 5) * 60 + 90);
    expect(day.distanceMeters).toBe(500_000);
    expect(day.night).toBeNull();
    expect(day.visits.map((v) => [v.stopIndex, v.arrivalMinutes, v.departureMinutes])).toEqual([
      [0, null, 570],
      [1, 690, 750],
      [2, 930, null],
    ]);
  });

  it('suggests a night wherever the drive limit falls, several times in one leg', () => {
    const days = run([15]);
    expect(hoursOf(days)).toEqual([6, 6, 3]);
    expect(days.map((day) => Math.round(day.distanceMeters))).toEqual([600_000, 600_000, 300_000]);
    expect(days[0].night).toMatchObject({ stopId: null, chosen: false, legIndex: 0 });
    expect(days[0].night!.location.lng).toBeCloseTo(6);
    expect(days[1].night!.location.lng).toBeCloseTo(12);
    expect(days[1].startMinutes).toBe(1440 + 9 * 60);
    expect(days[1].arrivalMinutes).toBe(1440 + 15 * 60);
    expect(days[2].startDriveSeconds).toBe(12 * HOUR);
  });

  it('ends a day at a stop reached just at the limit, and not at the destination', () => {
    const days = run([6, 6]);
    expect(hoursOf(days)).toEqual([6, 6]);
    expect(days[0].night).toMatchObject({ chosen: false, legFraction: 1 });
    expect(days[0].night!.stopId).toBe(days[0].visits.at(-1)!.stopId);
  });

  it('ignores a few seconds over the limit', () => {
    expect(run([6 + 20 / HOUR])).toHaveLength(1);
    expect(run([6 + 60 / HOUR])).toHaveLength(2);
  });

  it('ends a day at a chosen overnight and restarts the limit', () => {
    const days = run([2, 7], [{}, { overnight: true }]);
    expect(hoursOf(days)).toEqual([2, 6, 1]);
    expect(days[0].night).toMatchObject({ chosen: true });
  });

  it('ignores overnight on the first and last stop', () => {
    expect(run([2], [{ overnight: true }, { overnight: true }])).toHaveLength(1);
  });

  it('stretches a day to a chosen night within the grace, but no farther', () => {
    const grace = OVERNIGHT_GRACE_SECONDS / HOUR;
    const near = run([6 + grace, 2], [{}, { overnight: true }]);
    expect(hoursOf(near)).toEqual([8, 2]);
    expect(near[0].overLimitSeconds).toBe(2 * HOUR);
    const far = run([6 + grace + 0.5, 2], [{}, { overnight: true }]);
    expect(hoursOf(far)).toEqual([6, 2.5, 2]);
    expect(far.every((day) => day.overLimitSeconds === 0)).toBe(true);
  });

  it('counts two overnights at one place as a day without driving', () => {
    const days = run([2, 0, 2], [{}, { overnight: true }, { overnight: true }]);
    expect(hoursOf(days)).toEqual([2, 0, 2]);
  });

  it('closes a loop on the last day', () => {
    const days = run([4, 4], [], { roundTrip: true });
    expect(hoursOf(days)).toEqual([6, 2]);
    expect(days[1].visits.at(-1)).toMatchObject({ stopIndex: 0, departureMinutes: null });
  });

  it('starts after a long stay ends, and dates each day', () => {
    const days = run([2, 2], [{}, { overnight: true, visitMinutes: 2 * 1440 }], {
      departureDate: '2026-12-31',
      dayStartTime: '08:00',
    });
    expect(days.map((day) => [day.number, day.dayOffset, day.date])).toEqual([
      [1, 0, '2026-12-31'],
      [2, 3, '2027-01-03'],
    ]);
    expect(days[1].startMinutes).toBe(3 * 1440 + 8 * 60);
  });

  it('sets off on day 1 after the visit at the start', () => {
    const [day] = run([2], [{ visitMinutes: 120 }]);
    expect(day.startMinutes).toBe(11 * 60);
    expect(day.visits[0].departureMinutes).toBe(11 * 60);
    const [late] = run([2], [{ visitMinutes: 1440 }], { departureDate: '2026-05-01' });
    expect([late.dayOffset, late.date, late.startMinutes]).toEqual([1, '2026-05-02', 1980]);
  });

  it('ends a day at a visit that runs past the next start', () => {
    const days = run([2, 5, 1], [{}, { visitMinutes: 1440 }]);
    expect(hoursOf(days)).toEqual([2, 6]);
    expect(days[0].night).toMatchObject({ chosen: false, longVisit: true, legFraction: 1 });
    expect(days[1].dayOffset).toBe(2);
    // Up to the next start, it is only a long day.
    expect(run([2, 2], [{}, { visitMinutes: 1200 }])).toHaveLength(1);
  });

  it('needs a visit for a long visit, and marks one at a chosen night too', () => {
    // Driving alone runs past the next start.
    const driven = run([30, 1], [], { maxDriveMinutesPerDay: 1440, dayStartTime: '23:00' });
    expect(driven[0].night).toMatchObject({ stopId: null });
    expect(driven.every((day) => !day.night?.longVisit)).toBe(true);
    const chosen = run([2, 2], [{}, { overnight: true, visitMinutes: 1440 }]);
    expect(chosen[0].night).toMatchObject({ chosen: true, longVisit: true });
  });

  it('uses the configured limit', () => {
    expect(hoursOf(run([5], [], { maxDriveMinutesPerDay: 120 }))).toEqual([2, 2, 1]);
  });
});

describe('dayWaypoints', () => {
  it('puts suggested nights between the stops and ends days there', () => {
    const input = trip([2, 9, 1], [{}, {}, { overnight: true }]);
    const { points, dayEnds } = dayWaypoints(input.stops, scheduleTrip(input));
    expect(points.map((point) => point.name)).toEqual([
      'S0',
      'S1',
      'Suggested overnight 1',
      'S2',
      'S3',
    ]);
    expect(dayEnds).toEqual([2, 3]);
  });

  it('covers the drive back of a loop', () => {
    const input = trip([4, 4], [], { roundTrip: true });
    const { points, dayEnds } = dayWaypoints(input.stops, scheduleTrip(input));
    expect(points).toHaveLength(3);
    expect(dayEnds).toEqual([2]);
  });

  it('falls back to overnight stops without days', () => {
    const { stops } = trip([2, 2], [{}, { overnight: true }]);
    expect(dayWaypoints(stops, { days: [] }).dayEnds).toEqual([1]);
  });
});

describe('route points', () => {
  const { legs } = trip([2, 2]);

  it('finds the point after some driving', () => {
    expect(locateDriveTime(legs, 3 * HOUR)).toMatchObject({ legIndex: 1, legFraction: 0.5 });
    expect(locateDriveTime(legs, 3 * HOUR).location.lng).toBeCloseTo(3);
    expect(locateDriveTime(legs, 99 * HOUR).location.lng).toBeCloseTo(4);
    expect(locateDriveTime(legs, -1).location.lng).toBeCloseTo(0);
  });

  it('finds the nearest point, within a stretch of the route', () => {
    const near = nearestRoutePoint(legs, { lng: 2.5, lat: 0.3 });
    expect(near.legIndex).toBe(1);
    expect(near.routeDriveSeconds).toBeCloseTo(2.5 * HOUR, 0);
    const held = nearestRoutePoint(legs, { lng: 3.5, lat: 0 }, 0, HOUR);
    expect(held.routeDriveSeconds).toBe(HOUR);
    // A loop passes the same place twice: the stretch picks the pass.
    const loop = trip([3, 3], [], { roundTrip: true }).legs;
    const back = nearestRoutePoint(loop, { lng: 1, lat: 0 }, 3 * HOUR);
    expect(back.legIndex).toBe(1);
  });

  it('crosses the antimeridian the short way', () => {
    const leg: RouteLeg = {
      distanceMeters: 1,
      durationSeconds: 1,
      geometry: [
        [179, 0],
        [-179, 0],
      ],
      hasTolls: false,
    };
    expect(Math.abs(pointAlongLeg(leg, 0.5).lng)).toBeCloseTo(180);
  });
});

describe('a long leg with a detailed line', () => {
  it('places hundreds of nights without measuring the line again for each', () => {
    const geometry = Array.from({ length: 150_000 }, (_, i) => [i / 10_000, 0] as const);
    const leg = {
      distanceMeters: 1_600_000,
      durationSeconds: 900 * 3600,
      geometry,
      hasTolls: false,
    };
    const stops = [0, 15].map((lng) =>
      createStop({ name: String(lng), location: { lng, lat: 0 } }),
    );
    const settings = { ...DEFAULT_TRIP_SETTINGS, maxDriveMinutesPerDay: 60 };
    const started = performance.now();
    const { days } = scheduleTrip({ stops, legs: [leg], settings });
    // Well over ten seconds when each night measured the whole line.
    expect(performance.now() - started).toBeLessThan(2000);
    expect(days).toHaveLength(900);
    expect(days[449].night!.location.lng).toBeCloseTo(7.5, 2);
  });
});
