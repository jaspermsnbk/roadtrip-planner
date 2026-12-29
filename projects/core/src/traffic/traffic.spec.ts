import { createStop } from '../model/factories';
import { DEFAULT_TRIP_SETTINGS } from '../model/trip';
import type { RouteLeg } from '../model/route';
import { ProviderError } from '../providers/provider-error';
import type { Departure, TrafficProvider } from '../providers/types';
import { scheduleTrip } from '../schedule/schedule';
import { FakeTrafficProvider } from '../testing/fakes';
import { scheduledDrives } from './drives';
import { FallbackTrafficProvider } from './fallback';
import { RuleOfThumbTrafficProvider } from './rule-of-thumb';

const HOUR = 3600;
const leg = (hours: number, from = 0): RouteLeg => ({
  distanceMeters: hours * 90_000,
  durationSeconds: hours * HOUR,
  geometry: [
    [from, 0],
    [from + hours, 0],
  ],
  hasTolls: false,
});

async function hours(departure: Departure, base = 1): Promise<number> {
  const estimate = await new RuleOfThumbTrafficProvider().adjust({
    legs: [leg(base)],
    departures: [departure],
  });
  return estimate.legDurationsSeconds[0] / HOUR;
}

describe('RuleOfThumbTrafficProvider', () => {
  it('adds time by weekday and time of day, and none at night', async () => {
    // 2027-05-04 is a Tuesday, 05-07 a Friday, 05-09 a Sunday.
    expect(await hours({ date: '2027-05-04', time: '02:00' })).toBe(1);
    expect(await hours({ date: '2027-05-04', time: '17:00' })).toBeCloseTo(1.3);
    expect(await hours({ date: '2027-05-07', time: '17:00' })).toBeCloseTo(1.35);
    expect(await hours({ date: '2027-05-09', time: '15:00' })).toBeCloseTo(1.25);
    expect(await hours({ date: null, time: '17:00' })).toBeCloseTo(1.3);
  });

  it('follows the clock through a drive that leaves rush hour', async () => {
    // 18:30 to 19:00 at 1.3, then the evening's 1.05.
    const taken = await hours({ date: '2027-05-04', time: '18:30' }, 2);
    expect(taken).toBeGreaterThan(2 * 1.05);
    expect(taken).toBeLessThan(2 * 1.3);
  });
});

describe('scheduledDrives', () => {
  it('cuts the driving at stops and nights, each piece with its own departure', () => {
    const stops = [0, 4, 6].map((lng, i) => ({
      ...createStop({ id: `${i}`, name: `${i}`, location: { lng, lat: 0 } }),
      visitMinutes: i === 1 ? 30 : 0,
    }));
    const legs = [leg(4), leg(2, 4)];
    const settings = {
      ...DEFAULT_TRIP_SETTINGS,
      maxDriveMinutesPerDay: 180,
      departureDate: '2027-05-04',
    };
    const schedule = scheduleTrip({ stops, legs, settings });

    const drives = scheduledDrives(schedule, legs, settings.departureDate);

    expect(drives.map(({ day, leg, departure }) => [day, leg.durationSeconds, departure])).toEqual([
      [1, 3 * HOUR, { date: '2027-05-04', time: '09:00' }],
      [2, HOUR, { date: '2027-05-05', time: '09:00' }],
      // After an hour's driving and the half-hour visit.
      [2, 2 * HOUR, { date: '2027-05-05', time: '10:30' }],
    ]);
    expect(drives[0].leg.geometry.at(-1)![0]).toBeCloseTo(3);
    expect(drives[1].leg.geometry[0][0]).toBeCloseTo(3);
  });
});

describe('FallbackTrafficProvider', () => {
  const request = { legs: [leg(1)], departures: [{ date: null, time: '02:00' }] };
  const failing = (error: unknown): TrafficProvider => ({
    adjust: () => Promise.reject(error),
  });
  const provider = (preferred: TrafficProvider | null) =>
    new FallbackTrafficProvider(() => preferred, new RuleOfThumbTrafficProvider());

  it('uses the preferred provider when it answers', async () => {
    const result = await provider(new FakeTrafficProvider(2)).adjust(request);
    expect(result.legDurationsSeconds).toEqual([2 * HOUR]);
    expect(result.fallback).toBeUndefined();
  });

  it('uses the fallback without one, and says why when one fails', async () => {
    await expect(provider(null).adjust(request)).resolves.toMatchObject({
      legDurationsSeconds: [HOUR],
      estimated: true,
    });
    await expect(
      provider(failing(new ProviderError('network', 'offline'))).adjust(request),
    ).resolves.toMatchObject({ legDurationsSeconds: [HOUR], fallback: 'network' });
  });

  it('passes an abort on', async () => {
    await expect(
      provider(failing(new ProviderError('aborted', 'stop'))).adjust(request),
    ).rejects.toMatchObject({ code: 'aborted' });
  });
});
