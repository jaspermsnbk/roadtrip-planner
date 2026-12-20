import { fromPosition } from '../model/geo';
import type { RouteLeg, RouteResult } from '../model/route';
import { COST_CATEGORIES, type CostCategory, type Trip } from '../model/trip';
import { ProviderError } from '../providers/provider-error';
import type {
  FuelPrice,
  FuelPriceProvider,
  RequestOptions,
  TollEstimate,
  TollProvider,
} from '../providers/types';

export const METERS_PER_MILE = 1609.344;

/** Prices for one route leg; null where none is available. */
export interface LegPrices {
  readonly fuel: FuelPrice | null;
  readonly toll: TollEstimate | null;
}

export interface CostProviders {
  readonly fuel: FuelPriceProvider;
  readonly toll: TollProvider;
}

export interface CostInput {
  readonly trip: Pick<Trip, 'stops' | 'settings'>;
  /** The route through `trip.stops`; null while unknown. */
  readonly route: Pick<RouteResult, 'legs'> | null;
  /** One entry per route leg, from `priceRoute`. */
  readonly prices: readonly LegPrices[];
  /**
   * Where each day ends, in meters from the start along the route, ascending (from the daily-leg
   * scheduler). Without it the breakdown is by route leg.
   */
  readonly dayEndsMeters?: readonly number[];
  /**
   * The vehicle burns no fuel (electric): fuel is null, not priced from `settings.mpg`. Charging
   * costs are not estimated.
   */
  readonly noFuel?: boolean;
}

/** Amounts in the trip's currency. Fuel and tolls are null when they cannot be estimated. */
export interface CostAmounts {
  readonly fuel: number | null;
  readonly tolls: number | null;
  /** Hand-entered costs by category. */
  readonly entered: Readonly<Record<CostCategory, number>>;
  /** The sum of `entered`. */
  readonly enteredTotal: number;
  /** Everything known: leaves out a null fuel or tolls. */
  readonly total: number;
}

export interface CostPeriod extends CostAmounts {
  readonly distanceMeters: number;
}

export interface CostEstimate extends CostAmounts {
  /** `total` split evenly among `settings.travelers`. */
  readonly perTraveler: number;
  /** What `periods` are. */
  readonly periodKind: 'day' | 'leg';
  /** Empty without a route. */
  readonly periods: readonly CostPeriod[];
  /** The distinct estimates used, for showing where numbers came from. */
  readonly fuelSources: readonly FuelPrice[];
  readonly tollSources: readonly TollEstimate[];
}

/**
 * Asks the providers for each leg's fuel price (at the leg's start) and toll. A provider that fails
 * leaves null; only an abort rejects. With a user's fuel price, the fuel provider is not asked.
 */
export async function priceRoute(
  route: Pick<RouteResult, 'legs'>,
  providers: CostProviders,
  { fuelPricePerGallon = null }: { fuelPricePerGallon?: number | null } = {},
  options?: RequestOptions,
): Promise<LegPrices[]> {
  const orNull = <T>(promise: Promise<T>) =>
    promise.catch((error: unknown) => {
      if (error instanceof ProviderError && error.code === 'aborted') throw error;
      return null;
    });
  return Promise.all(
    route.legs.map(async (leg) => {
      const start = leg.geometry[0];
      const [fuel, toll] = await Promise.all([
        fuelPricePerGallon === null && start
          ? orNull(providers.fuel.getPrice(fromPosition(start), options))
          : null,
        orNull(providers.toll.estimate(oneLegRoute(leg), options)),
      ]);
      return { fuel, toll };
    }),
  );
}

function oneLegRoute(leg: RouteLeg): RouteResult {
  return { ...leg, legs: [leg] };
}

interface Slice {
  distanceMeters: number;
  fuel: number | null;
  tolls: number | null;
  entered: Record<CostCategory, number>;
}

const noCosts = () =>
  Object.fromEntries(COST_CATEGORIES.map((category) => [category, 0])) as Record<
    CostCategory,
    number
  >;

const plus = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

function withTotal({ fuel, tolls, entered, distanceMeters }: Slice): CostPeriod {
  const byHand = COST_CATEGORIES.reduce((sum, category) => sum + entered[category], 0);
  const total = (fuel ?? 0) + (tolls ?? 0) + byHand;
  return { fuel, tolls, entered, enteredTotal: byHand, distanceMeters, total };
}

/** The cost engine. Pure: prices are fetched beforehand with `priceRoute`. */
export function estimateCosts(input: CostInput): CostEstimate {
  const { trip, route, prices, dayEndsMeters, noFuel = false } = input;
  const { stops, settings } = trip;
  const legCount = stops.length < 2 ? 0 : settings.roundTrip ? stops.length : stops.length - 1;
  // A route that does not match the stops is treated as unknown.
  const legs = legCount === 0 ? [] : route?.legs.length === legCount ? route.legs : null;

  const fuelSources = new Map<string, FuelPrice>();
  const tollSources = new Map<string, TollEstimate>();
  const own = settings.fuelPricePerGallon;

  const legCosts = (legs ?? []).map((leg, i) => {
    const gallons = leg.distanceMeters / METERS_PER_MILE / settings.mpg;
    const { fuel: price = null, toll = null } = prices[i] ?? {};
    let fuel: number | null = null;
    if (noFuel) {
      // Left null.
    } else if (own !== null) {
      fuel = gallons * own;
    } else if (price && price.currency === settings.currency) {
      fuel = gallons * price.pricePerGallon;
      fuelSources.set(price.source, price);
    }
    let tolls: number | null = null;
    if (!leg.hasTolls) {
      tolls = 0;
    } else if (toll && toll.currency === settings.currency) {
      tolls = toll.amount;
      tollSources.set(toll.source, toll);
    }
    return { distanceMeters: leg.distanceMeters, fuel, tolls };
  });

  // Distance from the start to each leg's end, which is also where the next stop is.
  const legEnds: number[] = [];
  for (const { distanceMeters } of legCosts) legEnds.push((legEnds.at(-1) ?? 0) + distanceMeters);
  const length = legEnds.at(-1) ?? 0;

  const periodKind = dayEndsMeters ? 'day' : 'leg';
  let ends = legEnds;
  if (dayEndsMeters && legCosts.length) {
    ends = dayEndsMeters.map((end) => Math.min(end, length));
    // Whatever the days do not cover is one more day. A meter allows for rounding.
    if (length - (ends.at(-1) ?? 0) > 1) ends.push(length);
    else ends[ends.length - 1] = length;
  }

  const periods: Slice[] = ends.map((end, i) => ({
    distanceMeters: end - (ends[i - 1] ?? 0),
    fuel: 0,
    tolls: 0,
    entered: noCosts(),
  }));

  // Spreads each leg over the periods it crosses, in proportion to distance.
  legCosts.forEach((leg, i) => {
    const from = legEnds[i - 1] ?? 0;
    const to = legEnds[i];
    periods.forEach((period, p) => {
      let share: number;
      if (!dayEndsMeters) share = p === i ? 1 : 0;
      else if (to === from) share = 0;
      else
        share = Math.max(0, Math.min(to, ends[p]) - Math.max(from, ends[p - 1] ?? 0)) / (to - from);
      if (!share) return;
      period.fuel = plus(period.fuel, leg.fuel === null ? null : leg.fuel * share);
      period.tolls = plus(period.tolls, leg.tolls === null ? null : leg.tolls * share);
    });
  });

  const entered = noCosts();
  stops.forEach((stop, i) => {
    // A stop belongs to the period that reaches it; the start belongs to the first.
    const at = i === 0 ? 0 : (legEnds[i - 1] ?? 0);
    const reached = i === 0 ? 0 : dayEndsMeters ? ends.findIndex((end) => end >= at - 1) : i - 1;
    for (const { category, amount } of stop.costs) {
      entered[category] += amount;
      const period = periods[reached];
      if (period) period.entered[category] += amount;
    }
  });

  const whole = withTotal({
    distanceMeters: length,
    fuel:
      legs && !noFuel
        ? legCosts.reduce<number | null>((sum, leg) => plus(sum, leg.fuel), 0)
        : null,
    tolls: legs ? legCosts.reduce<number | null>((sum, leg) => plus(sum, leg.tolls), 0) : null,
    entered,
  });
  return {
    fuel: whole.fuel,
    tolls: whole.tolls,
    entered,
    enteredTotal: whole.enteredTotal,
    total: whole.total,
    perTraveler: whole.total / settings.travelers,
    periodKind,
    periods: periods.map(withTotal),
    fuelSources: [...fuelSources.values()],
    tollSources: [...tollSources.values()],
  };
}

/** `priceRoute` then `estimateCosts`, for callers such as the public API. */
export async function estimateTripCost(
  trip: CostInput['trip'],
  route: Pick<RouteResult, 'legs'> | null,
  providers: CostProviders,
  { dayEndsMeters, ...options }: RequestOptions & Pick<CostInput, 'dayEndsMeters'> = {},
): Promise<CostEstimate> {
  const prices = route ? await priceRoute(route, providers, trip.settings, options) : [];
  return estimateCosts({ trip, route, prices, dayEndsMeters });
}
