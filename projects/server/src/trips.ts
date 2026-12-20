/** The public API's trip handling: input, itinerary and cost, all computed by core. */
import {
  DEFAULT_TRIP_SETTINGS,
  PerMileTollProvider,
  ProviderError,
  RegionalFuelPriceProvider,
  TRIP_SCHEMA_VERSION,
  TripDataError,
  ValhallaRoutingProvider,
  createId,
  estimateTripCost,
  haversineMeters,
  parseTrip,
  scheduleTrip,
  type CostEstimate,
  type RouteResult,
  type Schedule,
  type Trip,
} from '@roadtrip/core';
import type { ServerConfig } from './config';
import { ApiError } from './errors';
import { Gate, type Upstream } from './upstream';

/** A schedule with more days than this is refused: it would be enormous and of no use. */
const MAX_DAYS = 365;
const MAX_API_COSTS = 2000;
/** One trip's routing: a long one is split into several requests, more if the router's limits are low. */
const MAX_ROUTING_REQUESTS = 100;
/** Bounds the route geometry held in memory for one trip. */
const MAX_ROUTING_BYTES = 20_000_000;

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Fills in what a caller may leave out, so that `parseTrip` judges the rest. */
export function tripFromInput(input: unknown, now: string, maxStops: number): Trip {
  if (!isFields(input)) throw new TripDataError('The body must be a JSON object');
  const stops = input['stops'] ?? [];
  if (Array.isArray(stops) && stops.length > maxStops) {
    throw new ApiError(413, 'too-many-stops', `This server takes at most ${maxStops} stops.`);
  }
  const withId = (item: unknown) => (isFields(item) ? { id: createId(), ...item } : item);
  const items = (value: unknown) => (Array.isArray(value) ? value.map(withId) : value);
  const settings = input['settings'] ?? {};
  const trip = parseTrip({
    name: 'Untitled trip',
    ...input,
    schemaVersion: TRIP_SCHEMA_VERSION,
    id: createId(),
    createdAt: now,
    updatedAt: now,
    settings: isFields(settings) ? { ...DEFAULT_TRIP_SETTINGS, ...settings } : settings,
    stops: Array.isArray(stops)
      ? stops.map((stop: unknown) =>
          isFields(stop)
            ? {
                id: createId(),
                overnight: false,
                note: '',
                visitMinutes: 0,
                ...stop,
                links: items(stop['links'] ?? []),
                costs: items(stop['costs'] ?? []),
              }
            : stop,
        )
      : stops,
  });
  // The estimate spreads every leg over every day, so bound the work and the answer.
  const costs = trip.stops.reduce((sum, stop) => sum + stop.costs.length, 0);
  if (costs > MAX_API_COSTS) {
    throw new ApiError(413, 'too-many-costs', `This server takes at most ${MAX_API_COSTS} costs.`);
  }
  return trip;
}

export interface Itinerary {
  readonly route: RouteResult | null;
  /** Null with fewer than two stops. */
  readonly schedule: Schedule | null;
}

/** Routes and schedules stored trips, a few at a time. */
export class Planner {
  private readonly gate = new Gate(2);

  constructor(
    private readonly config: Pick<
      ServerConfig,
      'routingUrl' | 'maxApiRouteKm' | 'maxRoutingSeconds'
    >,
    private readonly upstream: Upstream,
  ) {}

  /** `client` aborts when whoever asked has gone, which stops the routing. */
  async plan(trip: Trip, client?: AbortSignal): Promise<Itinerary> {
    if (trip.stops.length < 2) return { route: null, schedule: null };
    if (!this.config.routingUrl) {
      throw new ApiError(503, 'routing-not-configured', 'This server has no routing service.');
    }
    // Refused before the router is asked: the road is at least this long.
    const points = trip.stops.map((stop) => stop.location);
    if (trip.settings.roundTrip) points.push(points[0]);
    const meters = points
      .slice(1)
      .reduce((sum, point, i) => sum + haversineMeters(points[i], point), 0);
    if (meters > this.config.maxApiRouteKm * 1000) {
      throw new ApiError(
        422,
        'trip-too-long',
        `This server routes trips of at most ${this.config.maxApiRouteKm} km.`,
      );
    }
    // One deadline for all of it: the wait for a turn and every request.
    const deadline = AbortSignal.timeout(this.config.maxRoutingSeconds * 1000);
    const signal = client ? AbortSignal.any([deadline, client]) : deadline;
    try {
      return await this.gate.run(() => this.route(trip, signal), signal);
    } catch (error) {
      if (!signal.aborted) throw error;
      throw new ApiError(504, 'routing-timeout', 'Routing this trip took too long.');
    }
  }

  private async route(trip: Trip, signal: AbortSignal): Promise<Itinerary> {
    let requests = 0;
    let bytes = 0;
    const tooLarge = () =>
      new ApiError(422, 'route-too-large', 'This route is too large for this server.');
    const send = this.upstream.adapter('routing', (received) => {
      bytes += received;
      if (bytes > MAX_ROUTING_BYTES) throw tooLarge();
    });
    const routing = new ValhallaRoutingProvider({
      baseUrl: this.config.routingUrl,
      send: async (url, init) => {
        if (++requests > MAX_ROUTING_REQUESTS) throw tooLarge();
        return send(url, init);
      },
      // Waiting for a turn counts too; the upstream request has its own limit.
      timeoutMs: 60_000,
    });
    let route: RouteResult;
    try {
      route = await routing.route(
        {
          waypoints: trip.stops.map((stop) => stop.location),
          roundTrip: trip.settings.roundTrip,
        },
        { signal },
      );
    } catch (error) {
      throw routingError(error);
    }
    if (route.durationSeconds / (trip.settings.maxDriveMinutesPerDay * 60) > MAX_DAYS) {
      throw new ApiError(
        422,
        'trip-too-long',
        `This trip would take more than ${MAX_DAYS} days. Raise maxDriveMinutesPerDay.`,
      );
    }
    const schedule = scheduleTrip({ stops: trip.stops, legs: route.legs, settings: trip.settings });
    return { route, schedule };
  }
}

export async function costOfTrip(
  trip: Trip,
  planner: Planner,
  client?: AbortSignal,
): Promise<CostEstimate> {
  const { route, schedule } = await planner.plan(trip, client);
  let meters = 0;
  return estimateTripCost(
    trip,
    route,
    { fuel: new RegionalFuelPriceProvider(), toll: new PerMileTollProvider() },
    { dayEndsMeters: schedule?.days.map((day) => (meters += day.distanceMeters)) },
  );
}

function routingError(error: unknown): unknown {
  // `ApiError`s from the upstream arrive wrapped as a network failure.
  if (error instanceof ProviderError && error.cause instanceof ApiError) return error.cause;
  if (!(error instanceof ProviderError)) return error;
  if (error.code === 'not-found') {
    return new ApiError(422, 'no-route', 'No driving route connects these stops.');
  }
  if (error.code === 'bad-request') {
    return new ApiError(422, 'route-refused', 'The routing service refused these stops.');
  }
  if (error.code === 'rate-limited') {
    return new ApiError(503, 'busy', 'The routing service is busy.', error.retryAfterSeconds ?? 5);
  }
  return new ApiError(502, 'upstream-failed', 'The routing service failed.');
}
