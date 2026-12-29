import { computed, inject, linkedSignal, resource, Service, signal } from '@angular/core';
import { ProviderError, type LngLat, type RouteResult, type Trip } from '@roadtrip/core';
import { delay } from '../../providers/delay';
import { ROUTING_PROVIDER } from '../../providers/routing.provider';
import { routeKey } from '../offline/route-key';
import { SavedRoutes } from '../offline/saved-routes';
import { TripStore } from '../trips/trip-store';

/** Lets a burst of edits settle into one request. */
export const ROUTE_DEBOUNCE_MS = 250;

export type RouteStatus = 'idle' | 'loading' | 'ready' | 'error';

interface Request {
  readonly tripId: string;
  readonly waypoints: readonly LngLat[];
  readonly roundTrip: boolean;
}

const sameRequest = (a: Request | null, b: Request | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.tripId === b.tripId &&
    a.roundTrip === b.roundTrip &&
    a.waypoints.length === b.waypoints.length &&
    a.waypoints.every(
      ({ lng, lat }, i) => lng === b.waypoints[i].lng && lat === b.waypoints[i].lat,
    ));

/**
 * The open trip's driving route and the selected stop, shared by the planner's panels and map
 * layers. The route is derived from the stops and never stored.
 */
@Service()
export class RouteState {
  private readonly store = inject(TripStore);
  private readonly routing = inject(ROUTING_PROVIDER);
  private readonly savedRoutes = inject(SavedRoutes);

  /** The store's trip is briefly null while switching; keep the last one so nothing restarts. */
  private readonly trip = linkedSignal<Trip | null, Trip | null>({
    source: this.store.trip,
    computation: (trip, previous) => trip ?? previous?.value ?? null,
  });

  private readonly request = computed<Request | null>(
    () => {
      const trip = this.trip();
      return trip && trip.stops.length >= 2
        ? {
            tripId: trip.id,
            waypoints: trip.stops.map((stop) => stop.location),
            roundTrip: trip.settings.roundTrip,
          }
        : null;
    },
    { equal: sameRequest },
  );

  private readonly result = resource({
    params: () => this.request() ?? undefined,
    loader: async ({ params, abortSignal }) => {
      await delay(ROUTE_DEBOUNCE_MS, abortSignal);
      return this.load(params, abortSignal);
    },
  });

  /**
   * The route through the open trip's current stops, or null while there is none. `legs[i]`
   * starts at `stops[i]`; in a round trip the last leg returns to the first stop.
   */
  readonly route = computed<RouteResult | null>(() =>
    this.store.trip() && this.result.hasValue() ? this.result.value() : null,
  );

  /** `idle` with fewer than two stops. */
  readonly status = computed<RouteStatus>(() => {
    if (!this.request()) return 'idle';
    if (this.result.error()) return 'error';
    return this.result.hasValue() ? 'ready' : 'loading';
  });

  /** A message for the user when `status` is `error`. */
  readonly error = computed(() => {
    const error = this.result.error();
    return error ? describeRouteError(error) : null;
  });

  /** For drawing: keeps the last route on the map while its successor loads. */
  readonly drawnRoute = linkedSignal<
    { tripId: string | undefined; status: RouteStatus; route: RouteResult | null },
    RouteResult | null
  >({
    source: () => ({ tripId: this.request()?.tripId, status: this.status(), route: this.route() }),
    computation: ({ tripId, status, route }, previous) =>
      route ??
      (status === 'loading' && previous?.source.tripId === tripId
        ? (previous?.value ?? null)
        : null),
  });

  private readonly selection = signal<string | null>(null);

  readonly selectedStop = computed(
    () => this.store.trip()?.stops.find((stop) => stop.id === this.selection()) ?? null,
  );
  readonly selectedStopId = computed(() => this.selectedStop()?.id ?? null);

  selectStop(stopId: string | null): void {
    this.selection.set(stopId);
  }

  retry(): void {
    this.result.reload();
  }

  /** Asks the router; when it cannot be reached, the route it gave for these places before. */
  private async load(
    { tripId, waypoints, roundTrip }: Request,
    signal: AbortSignal,
  ): Promise<RouteResult> {
    const key = routeKey(waypoints, roundTrip);
    try {
      const route = await this.routing.route({ waypoints, roundTrip }, { signal });
      void this.savedRoutes.save(tripId, key, route);
      return route;
    } catch (error) {
      const unreachable =
        error instanceof ProviderError &&
        ['network', 'timeout', 'unavailable'].includes(error.code);
      const saved = unreachable ? await this.savedRoutes.load(tripId, key) : null;
      if (saved) return saved;
      throw error;
    }
  }
}

function describeRouteError(error: Error): string {
  switch (error instanceof ProviderError ? error.code : undefined) {
    case 'not-found':
      return 'No driving route connects these stops. Move or remove a stop.';
    case 'rate-limited':
      return 'The routing service is busy. Wait a moment, then try again.';
    case 'network':
    case 'timeout':
    case 'unavailable':
      return 'The routing service could not be reached. Your stops are saved.';
    default:
      return 'The route could not be calculated. Your stops are saved.';
  }
}
