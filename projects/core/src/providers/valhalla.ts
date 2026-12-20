import type { LngLat, Position } from '../model/geo';
import type { RouteLeg, RouteResult } from '../model/route';
import { asObject, invalidResponse, requestJson, type HttpProviderConfig } from './http';
import { decodePolyline6 } from './polyline';
import { ProviderError, type ProviderErrorCode } from './provider-error';
import type {
  MatrixRequest,
  MatrixResult,
  RequestOptions,
  RouteRequest,
  RoutingProvider,
} from './types';

/** Valhalla's default `service_limits.auto.max_locations`. */
const MAX_ROUTE_LOCATIONS = 20;
/** Valhalla's default `service_limits.auto.max_matrix_location_pairs`. */
const MAX_MATRIX_PAIRS = 2500;
const MAX_MATRIX_SIDE = 50;
/** Valhalla error codes for "too many locations" and "path too long". */
const REQUEST_TOO_LARGE = [150, 154];
/** Valhalla error codes for unconnected, unsnappable or unreachable locations. */
const NO_ROUTE = [170, 171, 441, 442];

/**
 * Driving routes from a Valhalla server. Trips longer than one request allows are split into
 * several, so there is no cap on stops.
 */
export class ValhallaRoutingProvider implements RoutingProvider {
  constructor(private readonly config: HttpProviderConfig) {}

  async route(
    { waypoints, roundTrip }: RouteRequest,
    options?: RequestOptions,
  ): Promise<RouteResult> {
    if (waypoints.length < 2) {
      throw new ProviderError('bad-request', 'A route needs at least two waypoints');
    }
    const legs = await this.legs(roundTrip ? [...waypoints, waypoints[0]] : waypoints, options);
    const geometry: Position[] = [];
    for (const leg of legs) {
      for (const position of leg.geometry) {
        const last = geometry.at(-1);
        // Consecutive legs share their joint.
        if (!last || last[0] !== position[0] || last[1] !== position[1]) {
          geometry.push(position);
        }
      }
    }
    return {
      legs,
      distanceMeters: legs.reduce((sum, leg) => sum + leg.distanceMeters, 0),
      durationSeconds: legs.reduce((sum, leg) => sum + leg.durationSeconds, 0),
      geometry,
      hasTolls: legs.some((leg) => leg.hasTolls),
    };
  }

  async matrix(
    { sources, targets }: MatrixRequest,
    options?: RequestOptions,
  ): Promise<MatrixResult> {
    const durationsSeconds: (number | null)[][] = sources.map(() => []);
    const distancesMeters: (number | null)[][] = sources.map(() => []);
    if (!sources.length || !targets.length) {
      return { durationsSeconds, distancesMeters };
    }
    const targetStep = Math.min(
      targets.length,
      Math.floor(MAX_MATRIX_PAIRS / Math.min(sources.length, MAX_MATRIX_SIDE)),
    );
    const sourceStep = Math.floor(MAX_MATRIX_PAIRS / targetStep);
    for (let s = 0; s < sources.length; s += sourceStep) {
      for (let t = 0; t < targets.length; t += targetStep) {
        const from = sources.slice(s, s + sourceStep);
        const to = targets.slice(t, t + targetStep);
        const rows = asObject(
          await this.post(
            '/sources_to_targets',
            { sources: from.map(location), targets: to.map(location), verbose: true },
            options,
          ),
        )['sources_to_targets'];
        if (!Array.isArray(rows) || rows.length !== from.length) {
          throw invalidResponse('bad matrix');
        }
        rows.forEach((row: unknown, i) => {
          if (!Array.isArray(row) || row.length !== to.length) {
            throw invalidResponse('bad matrix row');
          }
          for (const cell of row) {
            const { time, distance } = asObject(cell);
            durationsSeconds[s + i].push(orNull(time));
            const kilometers = orNull(distance);
            distancesMeters[s + i].push(kilometers === null ? null : kilometers * 1000);
          }
        });
      }
    }
    return { durationsSeconds, distancesMeters };
  }

  private async legs(points: readonly LngLat[], options?: RequestOptions): Promise<RouteLeg[]> {
    if (points.length > MAX_ROUTE_LOCATIONS) {
      const legs: RouteLeg[] = [];
      // Chunks overlap by one point: the end of one is the start of the next.
      for (let i = 0; i < points.length - 1; i += MAX_ROUTE_LOCATIONS - 1) {
        legs.push(...(await this.legs(points.slice(i, i + MAX_ROUTE_LOCATIONS), options)));
      }
      return legs;
    }
    try {
      const body = await this.post(
        '/route',
        { locations: points.map(location), directions_type: 'maneuvers' },
        options,
      );
      const legs = asObject(asObject(body)['trip'])['legs'];
      if (!Array.isArray(legs) || legs.length !== points.length - 1) {
        throw invalidResponse('bad route legs');
      }
      return legs.map(parseLeg);
    } catch (error) {
      // Server limits are configurable and may be lower than the defaults: split and retry.
      if (points.length > 2 && isTooLarge(error)) {
        const middle = Math.floor(points.length / 2);
        return [
          ...(await this.legs(points.slice(0, middle + 1), options)),
          ...(await this.legs(points.slice(middle), options)),
        ];
      }
      throw error;
    }
  }

  private post(path: string, body: object, options?: RequestOptions): Promise<unknown> {
    return requestJson(
      this.config,
      path,
      {
        method: 'POST',
        // Not application/json: that needs a CORS preflight, which Valhalla does not answer.
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ ...body, costing: 'auto', units: 'kilometers' }),
      },
      options,
      noRouteCode,
    );
  }
}

const location = ({ lat, lng }: LngLat) => ({ lat, lon: lng });

const orNull = (value: unknown) => (typeof value === 'number' ? value : null);

function noRouteCode(body: unknown): ProviderErrorCode | undefined {
  return NO_ROUTE.includes(asObject(body)['error_code'] as number) ? 'not-found' : undefined;
}

function isTooLarge(error: unknown): boolean {
  return (
    error instanceof ProviderError &&
    REQUEST_TOO_LARGE.includes(asObject(error.cause)['error_code'] as number)
  );
}

function parseLeg(value: unknown): RouteLeg {
  const { summary, shape, maneuvers } = asObject(value);
  const { length, time, has_toll } = asObject(summary);
  if (typeof length !== 'number' || typeof time !== 'number' || typeof shape !== 'string') {
    throw invalidResponse('bad route leg');
  }
  const distanceMeters = length * 1000;
  const tolled = (Array.isArray(maneuvers) ? maneuvers : [])
    .map(asObject)
    .filter((maneuver) => maneuver['toll'] === true);
  const hasTolls = has_toll === true || tolled.length > 0;
  // Valhalla flags a whole maneuver when any part of it is tolled, so this is an upper bound.
  const tolledMeters = tolled.reduce(
    (sum, maneuver) => sum + (orNull(maneuver['length']) ?? 0) * 1000,
    0,
  );
  const tollDistanceMeters = hasTolls
    ? Math.min(tolledMeters, distanceMeters) || undefined
    : has_toll === false
      ? 0
      : undefined;
  return {
    distanceMeters,
    durationSeconds: time,
    geometry: decodePolyline6(shape),
    hasTolls,
    ...(tollDistanceMeters === undefined ? {} : { tollDistanceMeters }),
  };
}
