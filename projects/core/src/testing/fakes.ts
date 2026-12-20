import { haversineMeters, toPosition, type LngLat } from '../model/geo';
import type { RouteLeg, RouteResult } from '../model/route';
import { ProviderError } from '../providers/provider-error';
import type {
  FuelPriceProvider,
  GeocodingProvider,
  Place,
  Poi,
  PoiProvider,
  PoiResult,
  RequestOptions,
  RoutingProvider,
  TollProvider,
  TrafficProvider,
} from '../providers/types';

/** Deterministic in-memory providers: straight lines at a constant speed. */

export const FAKE_SPEED_METERS_PER_SECOND = 25;

function throwIfAborted(options?: RequestOptions): void {
  if (options?.signal?.aborted) {
    throw new ProviderError('aborted', 'Request aborted');
  }
}

export class FakeRoutingProvider implements RoutingProvider {
  constructor(private readonly config: { hasTolls?: boolean } = {}) {}

  async route(
    { waypoints, roundTrip }: Parameters<RoutingProvider['route']>[0],
    options?: RequestOptions,
  ): Promise<RouteResult> {
    throwIfAborted(options);
    if (waypoints.length < 2) {
      throw new ProviderError('bad-request', 'A route needs at least two waypoints');
    }
    const points = roundTrip ? [...waypoints, waypoints[0]] : waypoints;
    const hasTolls = this.config.hasTolls ?? false;
    const legs: RouteLeg[] = points.slice(1).map((to, index) => {
      const from = points[index];
      const distanceMeters = haversineMeters(from, to);
      return {
        distanceMeters,
        durationSeconds: distanceMeters / FAKE_SPEED_METERS_PER_SECOND,
        geometry: [toPosition(from), toPosition(to)],
        hasTolls,
      };
    });
    return {
      legs,
      distanceMeters: legs.reduce((sum, leg) => sum + leg.distanceMeters, 0),
      durationSeconds: legs.reduce((sum, leg) => sum + leg.durationSeconds, 0),
      geometry: points.map(toPosition),
      hasTolls,
    };
  }

  async matrix(
    { sources, targets }: Parameters<RoutingProvider['matrix']>[0],
    options?: RequestOptions,
  ) {
    throwIfAborted(options);
    const distancesMeters = sources.map((from) => targets.map((to) => haversineMeters(from, to)));
    return {
      distancesMeters,
      durationsSeconds: distancesMeters.map((row) =>
        row.map((meters) => meters / FAKE_SPEED_METERS_PER_SECOND),
      ),
    };
  }
}

export const FAKE_PLACES: readonly Place[] = [
  { name: 'Denver', label: 'Denver, Colorado', location: { lng: -104.99, lat: 39.739 } },
  { name: 'Moab', label: 'Moab, Utah', location: { lng: -109.55, lat: 38.573 } },
  { name: 'Las Vegas', label: 'Las Vegas, Nevada', location: { lng: -115.139, lat: 36.17 } },
];

export class FakeGeocodingProvider implements GeocodingProvider {
  constructor(private readonly places: readonly Place[] = FAKE_PLACES) {}

  async search(
    { text, limit }: Parameters<GeocodingProvider['search']>[0],
    options?: RequestOptions,
  ) {
    throwIfAborted(options);
    const needle = text.trim().toLowerCase();
    return this.places
      .filter((place) => needle && place.label.toLowerCase().includes(needle))
      .slice(0, limit);
  }

  async reverse(location: LngLat, options?: RequestOptions) {
    throwIfAborted(options);
    const nearest = [...this.places].sort(
      (a, b) => haversineMeters(a.location, location) - haversineMeters(b.location, location),
    );
    return nearest[0] ?? null;
  }
}

export class FakePoiProvider implements PoiProvider {
  constructor(private readonly pois: readonly Poi[] = []) {}

  /** Filters by category only; the path and buffer are ignored. */
  async search(
    { categories, limit }: Parameters<PoiProvider['search']>[0],
    options?: RequestOptions,
  ): Promise<PoiResult> {
    throwIfAborted(options);
    const pois = this.pois.filter((poi) => categories.includes(poi.category)).slice(0, limit);
    return { pois, truncated: [], incomplete: false };
  }
}

const FAKE_SOURCE = { estimated: true, source: 'Fake test data' } as const;

export class FakeFuelPriceProvider implements FuelPriceProvider {
  constructor(private readonly pricePerGallon = 4) {}

  async getPrice(_location: LngLat, options?: RequestOptions) {
    throwIfAborted(options);
    return { pricePerGallon: this.pricePerGallon, currency: 'USD', ...FAKE_SOURCE };
  }
}

export class FakeTollProvider implements TollProvider {
  constructor(private readonly amountWhenTolled = 10) {}

  async estimate(route: RouteResult, options?: RequestOptions) {
    throwIfAborted(options);
    const amount = route.hasTolls ? this.amountWhenTolled : 0;
    return { amount, currency: 'USD', ...FAKE_SOURCE };
  }
}

export class FakeTrafficProvider implements TrafficProvider {
  constructor(private readonly factor = 1.2) {}

  async adjust({ route }: Parameters<TrafficProvider['adjust']>[0], options?: RequestOptions) {
    throwIfAborted(options);
    return {
      legDurationsSeconds: route.legs.map((leg) => leg.durationSeconds * this.factor),
      ...FAKE_SOURCE,
    };
  }
}
