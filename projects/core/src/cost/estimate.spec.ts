import { describe, expect, it } from 'vitest';
import { createStop, createTrip } from '../model/factories';
import type { RouteLeg } from '../model/route';
import type { StopCost, TripSettings } from '../model/trip';
import { ProviderError } from '../providers/provider-error';
import { FakeFuelPriceProvider, FakeTollProvider } from '../testing/fakes';
import { estimateCosts, estimateTripCost, METERS_PER_MILE, priceRoute } from './estimate';
import { PerMileTollProvider, RegionalFuelPriceProvider } from './providers';
import { fuelRegion } from './regions';

const providers = { fuel: new FakeFuelPriceProvider(4), toll: new FakeTollProvider(10) };

const leg = (miles: number, extra: Partial<RouteLeg> = {}): RouteLeg => ({
  distanceMeters: miles * METERS_PER_MILE,
  durationSeconds: miles * 60,
  geometry: [[-104.99, 39.739]],
  hasTolls: false,
  ...extra,
});

const cost = (id: string, category: StopCost['category'], amount: number): StopCost => ({
  id,
  category,
  amount,
});

const trip = (settings: Partial<TripSettings> = {}, ...costs: StopCost[][]) =>
  createTrip({
    now: '2026-01-01T00:00:00Z',
    settings,
    stops: costs.map((list, i) =>
      createStop({ name: `Stop ${i}`, location: { lng: -104 - i, lat: 39 }, costs: list }),
    ),
  });

describe('estimateCosts', () => {
  const route = { legs: [leg(100), leg(200, { hasTolls: true })] };
  const three = trip(
    { travelers: 4 },
    [cost('a', 'parking', 5)],
    [cost('b', 'lodging', 100)],
    [cost('c', 'food', 20)],
  );

  it('totals fuel, tolls and entered costs and splits them', async () => {
    const estimate = await estimateTripCost(three, route, providers);
    // 300 miles at 25 mpg and $4.
    expect(estimate.fuel).toBeCloseTo(48);
    expect(estimate.tolls).toBe(10);
    expect(estimate.entered).toMatchObject({ lodging: 100, food: 20, parking: 5, other: 0 });
    expect(estimate.total).toBeCloseTo(183);
    expect(estimate.perTraveler).toBeCloseTo(45.75);
    expect(estimate.fuelSources).toHaveLength(1);
    expect(estimate.tollSources).toHaveLength(1);
  });

  it('breaks down by route leg without day boundaries', async () => {
    const { periods, periodKind } = await estimateTripCost(three, route, providers);
    expect(periodKind).toBe('leg');
    expect(periods.map(({ total }) => Math.round(total))).toEqual([121, 62]);
  });

  it('adds up entered costs without a rounding residue from fuel and tolls', async () => {
    const two = trip({}, [], []);
    for (let miles = 20; miles <= 600; miles++) {
      const tolled = leg(miles, { hasTolls: true, tollDistanceMeters: miles * METERS_PER_MILE });
      const { periods, enteredTotal } = await estimateTripCost(
        two,
        { legs: [tolled] },
        { fuel: new RegionalFuelPriceProvider(), toll: new PerMileTollProvider() },
      );
      expect([enteredTotal, periods[0].enteredTotal]).toEqual([0, 0]);
    }
  });

  it('breaks down by day, splitting legs by distance', async () => {
    const dayEndsMeters = [150 * METERS_PER_MILE];
    const { periods, periodKind, total } = await estimateTripCost(three, route, providers, {
      dayEndsMeters,
    });
    expect(periodKind).toBe('day');
    expect(periods.map((day) => Math.round(day.distanceMeters / METERS_PER_MILE))).toEqual([
      150, 150,
    ]);
    // Day 1: all of leg 1, a quarter of leg 2, and the costs at the first two stops.
    expect(periods[0].fuel).toBeCloseTo(24);
    expect(periods[0].tolls).toBeCloseTo(2.5);
    expect(periods[0].entered).toMatchObject({ parking: 5, lodging: 100, food: 0 });
    expect(periods[1].entered.food).toBe(20);
    expect(periods[0].total + periods[1].total).toBeCloseTo(total);
  });

  it('puts a stop where a day ends in that day', async () => {
    const { periods } = await estimateTripCost(three, route, providers, {
      dayEndsMeters: [100 * METERS_PER_MILE, 300 * METERS_PER_MILE],
    });
    expect(periods).toHaveLength(2);
    expect(periods[0].entered.lodging).toBe(100);
    expect(periods[0].tolls).toBe(0);
  });

  it('counts the drive back, and the start once, on a round trip', async () => {
    const loop = trip({ roundTrip: true }, [cost('a', 'other', 7)], []);
    const estimate = await estimateTripCost(loop, { legs: [leg(50), leg(50)] }, providers);
    expect(estimate.fuel).toBeCloseTo(16);
    expect(estimate.entered.other).toBe(7);
    expect(estimate.periods).toHaveLength(2);
  });

  it("uses the user's fuel price, without asking the provider", async () => {
    const failing = {
      ...providers,
      fuel: { getPrice: () => Promise.reject(new Error('should not be asked')) },
    };
    const own = trip({ fuelPricePerGallon: 5 }, [], []);
    const estimate = await estimateTripCost(own, { legs: [leg(100)] }, failing);
    expect(estimate.fuel).toBeCloseTo(20);
    expect(estimate.fuelSources).toEqual([]);
  });

  it('leaves out, not invents, what cannot be estimated', async () => {
    const tolled = { legs: [leg(100, { hasTolls: true })] };
    const two = trip({ currency: 'EUR' }, [cost('a', 'lodging', 80)], []);
    const foreign = await estimateTripCost(two, tolled, providers);
    expect(foreign).toMatchObject({ fuel: null, tolls: null, total: 80 });

    const noRoute = await estimateTripCost(
      trip({}, [cost('a', 'lodging', 80)], []),
      null,
      providers,
    );
    expect(noRoute).toMatchObject({ fuel: null, tolls: null, total: 80, periods: [] });

    const stale = await estimateTripCost(three, { legs: [leg(1)] }, providers);
    expect(stale.fuel).toBeNull();
  });

  it('needs no route for a single stop', async () => {
    const one = trip({}, [cost('a', 'activity', 15)]);
    const estimate = await estimateTripCost(one, null, providers);
    expect(estimate).toMatchObject({ fuel: 0, tolls: 0, total: 15 });
  });

  it('rejects when aborted', async () => {
    const aborted = { getPrice: () => Promise.reject(new ProviderError('aborted', 'x')) };
    await expect(
      priceRoute({ legs: [leg(1)] }, { ...providers, fuel: aborted }),
    ).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('bundled estimates', () => {
  it.each([
    ['Denver', -104.99, 39.739, 'rocky-mountain'],
    ['Moab', -109.55, 38.573, 'rocky-mountain'],
    ['Las Vegas', -115.139, 36.17, 'west-coast'],
    ['Phoenix', -112.07, 33.45, 'west-coast'],
    ['Seattle', -122.33, 47.6, 'west-coast'],
    ['Anchorage', -149.9, 61.2, 'west-coast'],
    ['Honolulu', -157.86, 21.3, 'west-coast'],
    ['Los Angeles', -118.24, 34.05, 'california'],
    ['San Francisco', -122.42, 37.77, 'california'],
    ['Albuquerque', -106.65, 35.08, 'gulf-coast'],
    ['Houston', -95.37, 29.76, 'gulf-coast'],
    ['New Orleans', -90.07, 29.95, 'gulf-coast'],
    ['Chicago', -87.63, 41.88, 'midwest'],
    ['Oklahoma City', -97.52, 35.47, 'midwest'],
    ['Nashville', -86.78, 36.16, 'midwest'],
    ['Columbus', -83.0, 39.96, 'midwest'],
    ['Boston', -71.06, 42.36, 'east-coast'],
    ['Miami', -80.19, 25.76, 'east-coast'],
    ['Atlanta', -84.39, 33.75, 'east-coast'],
    ['Pittsburgh', -79.99, 40.44, 'east-coast'],
    ['El Paso', -106.49, 31.76, 'gulf-coast'],
    ['Laredo', -99.51, 27.51, 'gulf-coast'],
    ['McAllen', -98.23, 26.2, 'gulf-coast'],
    ['Brownsville', -97.5, 25.9, 'gulf-coast'],
    ['Key West', -81.78, 24.56, 'east-coast'],
    ['Anna Maria', -82.73, 27.53, 'east-coast'],
    ['Clearwater Beach', -82.83, 27.98, 'east-coast'],
    ['Sanibel', -82.08, 26.45, 'east-coast'],
    ['Nantucket', -70.1, 41.28, 'east-coast'],
    ['Niagara Falls NY', -79.04, 43.09, 'east-coast'],
    ['Sault Ste. Marie MI', -84.35, 46.49, 'midwest'],
    ['Yuma', -114.62, 32.69, 'west-coast'],
    ['Juneau', -134.42, 58.3, 'west-coast'],
    ['Ketchikan', -131.65, 55.34, 'west-coast'],
    ['Sitka', -135.33, 57.05, 'west-coast'],
    ['Skagway', -135.31, 59.46, 'west-coast'],
    ['Kodiak', -152.41, 57.79, 'west-coast'],
    ['Whitehorse', -135.06, 60.72, 'us'],
    ['Toronto', -79.38, 43.65, 'us'],
    ['Paris', 2.35, 48.86, 'us'],
  ])('puts %s in its region', (_, lng, lat, region) => {
    expect(fuelRegion({ lng, lat })).toBe(region);
  });

  it('labels regional prices as estimates with source and date', async () => {
    await expect(
      new RegionalFuelPriceProvider().getPrice({ lng: -104.99, lat: 39.739 }),
    ).resolves.toMatchObject({
      pricePerGallon: 3.098,
      estimated: true,
      asOf: '2026-12-14',
      source: expect.stringContaining(
        'Rocky Mountain regional average, regular gasoline: U.S. Energy',
      ),
    });
  });

  it('estimates tolls from the tolled distance only, and not at all without it', async () => {
    const tolls = new PerMileTollProvider();
    const estimate = (legs: RouteLeg[]) =>
      tolls.estimate({ ...leg(0), legs, hasTolls: legs.some((l) => l.hasTolls) });
    await expect(
      estimate([leg(500, { hasTolls: true, tollDistanceMeters: 100 * METERS_PER_MILE }), leg(9)]),
    ).resolves.toMatchObject({ amount: expect.closeTo(10.6), estimated: true });
    await expect(estimate([leg(5, { hasTolls: true })])).resolves.toBeNull();
    await expect(estimate([leg(5)])).resolves.toMatchObject({ amount: 0 });
  });
});

describe('estimateCosts without fuel', () => {
  it('leaves fuel out, even with a price of your own, and still counts the rest', () => {
    const estimate = estimateCosts({
      trip: trip({ fuelPricePerGallon: 5 }, [cost('a', 'parking', 5)], []),
      route: { legs: [leg(100, { hasTolls: true })] },
      prices: [{ fuel: null, toll: { amount: 10, currency: 'USD', estimated: true, source: 's' } }],
      noFuel: true,
    });
    expect(estimate.fuel).toBeNull();
    expect(estimate.periods[0].fuel).toBeNull();
    expect(estimate.total).toBe(15);
    expect(estimate.fuelSources).toEqual([]);
  });
});
