/** The public API's trip handling: input, itinerary and cost, all computed by core. */
import {
  DEFAULT_TRIP_SETTINGS,
  PerMileTollProvider,
  ProviderError,
  RegionalFuelPriceProvider,
  TRIP_SCHEMA_VERSION,
  TripDataError,
  createId,
  estimateTripCost,
  parseTrip,
  scheduleTrip,
  type CostEstimate,
  type RouteResult,
  type RoutingProvider,
  type Schedule,
  type Trip,
} from '@roadtrip/core';
import { ApiError } from './errors';

/** A schedule with more days than this is refused: it would be enormous and of no use. */
const MAX_DAYS = 1000;
const MAX_API_COSTS = 2000;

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
  return parseTrip({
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
}

export interface Itinerary {
  readonly route: RouteResult | null;
  /** Null with fewer than two stops. */
  readonly schedule: Schedule | null;
}

export async function planTrip(trip: Trip, routing: RoutingProvider | null): Promise<Itinerary> {
  if (trip.stops.length < 2) return { route: null, schedule: null };
  if (!routing) {
    throw new ApiError(503, 'routing-not-configured', 'This server has no routing service.');
  }
  let route: RouteResult;
  try {
    route = await routing.route({
      waypoints: trip.stops.map((stop) => stop.location),
      roundTrip: trip.settings.roundTrip,
    });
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

export async function costOfTrip(
  trip: Trip,
  routing: RoutingProvider | null,
): Promise<CostEstimate> {
  // The estimate spreads every leg over every day, so bound the work and the answer.
  const costs = trip.stops.reduce((sum, stop) => sum + stop.costs.length, 0);
  if (costs > MAX_API_COSTS) {
    throw new ApiError(413, 'too-many-costs', `At most ${MAX_API_COSTS} costs can be estimated.`);
  }
  const { route, schedule } = await planTrip(trip, routing);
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
