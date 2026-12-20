import { computed, effect, inject, linkedSignal, Service, signal, untracked } from '@angular/core';
import {
  createId,
  ProviderError,
  TRIP_LIMITS,
  TripDataError,
  type ChargerType,
  type Poi,
  type PoiCategory,
} from '@roadtrip/core';
import { POI_PROVIDER } from '../../providers/poi.provider';
import { ROUTING_PROVIDER } from '../../providers/routing.provider';
import { RouteState } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';
import { VehicleStore } from '../vehicles/vehicle-store';
import {
  chargerMatches,
  detourSeconds,
  indexRoute,
  locate,
  MATRIX_GROUP,
  METERS_PER_MILE,
  reachMeters,
  routeSections,
  SIGHTS,
  spread,
  type Candidate,
} from './discovery';

export const PAGE_SIZE = 20;

export interface Result extends Candidate {
  /** Undefined until timed, or when timing failed. */
  readonly detourSeconds: number | undefined;
  /** Already a stop. */
  readonly added: boolean;
}

interface Search {
  readonly tripId: string;
  readonly status: 'loading' | 'done' | 'error';
  readonly error?: string;
  readonly pois: readonly Poi[];
  readonly truncated: readonly PoiCategory[];
  readonly incomplete: boolean;
  readonly categories: readonly PoiCategory[];
  readonly bufferMeters: number;
  /** The stops searched along, to tell when the route has changed. */
  readonly stops: readonly string[];
  readonly roundTrip: boolean;
}

interface Detour {
  readonly anchors: string;
  /** Null when no road leads there. */
  readonly seconds: number | null;
}

const place = ({ lng, lat }: { lng: number; lat: number }) => `${lng},${lat}`;

/** The search for places along the route, shared by the panel and the map layers. */
@Service()
export class DiscoveryState {
  private readonly store = inject(TripStore);
  private readonly route = inject(RouteState);
  private readonly pois = inject(POI_PROVIDER);
  private readonly routing = inject(ROUTING_PROVIDER);

  readonly categories = signal<readonly PoiCategory[]>(SIGHTS);
  readonly bufferMiles = signal('3');
  readonly selectedId = signal<string | null>(null);
  private readonly vehicle = inject(VehicleStore).selected;
  /** The charger-type filter: an electric vehicle's connectors, until changed. None shows all. */
  readonly chargerTypes = linkedSignal<readonly ChargerType[]>(() => {
    const vehicle = this.vehicle();
    return vehicle?.kind === 'electric' ? vehicle.connectors : [];
  });
  readonly unlistedChargers = signal(true);

  private readonly search = signal<Search | null>(null);
  private readonly detours = signal<ReadonlyMap<string, Detour>>(new Map());
  private readonly limit = signal(PAGE_SIZE);
  readonly timingError = signal(false);
  private searching = new AbortController();
  private timing: AbortController | null = null;

  /** The last search, if it belongs to the open trip. */
  private readonly current = computed(() => {
    const search = this.search();
    return search && search.tripId === this.store.trip()?.id ? search : null;
  });
  readonly status = computed(() => this.current()?.status ?? 'idle');
  readonly error = computed(() => this.current()?.error ?? null);
  readonly truncated = computed(() => this.current()?.truncated ?? []);
  readonly incomplete = computed(() => this.current()?.incomplete ?? false);
  /** The corridor width of the last search. */
  readonly searchedMiles = computed(() =>
    Math.round((this.current()?.bufferMeters ?? 0) / METERS_PER_MILE),
  );

  readonly sections = computed(() => {
    const route = this.route.route();
    return route ? routeSections(route) : [];
  });
  /** Which section to search; stays put while the route is recalculated. */
  readonly section = linkedSignal<number, number>({
    source: () => this.sections().length,
    computation: (count, previous) => {
      const chosen = previous?.value ?? 0;
      return count ? Math.min(chosen, count - 1) : chosen;
    },
  });

  /** What the route is indexed from: nothing without a search, so that editing stays cheap. */
  private readonly indexSource = computed(
    () => {
      const trip = this.store.trip();
      if (!trip || !this.current()) return null;
      return {
        tripId: trip.id,
        idle: this.route.status() === 'idle',
        route: this.route.route(),
        stops: trip.stops,
      };
    },
    {
      // Notes, costs and the like leave the index alone.
      equal: (a, b) =>
        a === b ||
        (!!a &&
          !!b &&
          a.tripId === b.tripId &&
          a.idle === b.idle &&
          a.route === b.route &&
          a.stops.length === b.stops.length &&
          a.stops.every(
            (stop, i) =>
              stop.name === b.stops[i].name && place(stop.location) === place(b.stops[i].location),
          )),
    },
  );

  /** The route the results are measured against; kept while its successor loads. */
  private readonly index = linkedSignal<
    ReturnType<DiscoveryState['indexSource']>,
    ReturnType<typeof indexRoute> | null
  >({
    source: () => this.indexSource(),
    computation: (source, previous) => {
      if (!source) return null;
      const { tripId, idle, route, stops } = source;
      if (route) return indexRoute(route, stops);
      return !idle && previous?.source?.tripId === tripId ? (previous?.value ?? null) : null;
    },
  });

  private readonly located = computed(() => {
    const legs = this.index();
    const search = this.current();
    return legs?.length && search ? search.pois.map((poi) => locate(poi, legs)) : [];
  });

  private readonly stopPlaces = computed(
    () => new Set((this.store.trip()?.stops ?? []).map(({ location }) => place(location))),
  );

  private readonly maxDetourSeconds = computed(
    () => (this.store.trip()?.settings.maxDetourMinutes ?? 0) * 60,
  );

  /** Places worth timing, those already timed first so that they stay listed. */
  private readonly eligible = computed(() => {
    const reach = reachMeters(this.maxDetourSeconds() / 60);
    // A route that has since moved leaves some results far behind.
    const corridor = (this.current()?.bufferMeters ?? 0) * 1.5;
    const categories = this.categories();
    const types = this.chargerTypes();
    const unlisted = this.unlistedChargers();
    const near = this.located().filter(
      ({ poi, offsetMeters }) =>
        categories.includes(poi.category) &&
        offsetMeters <= Math.min(reach, corridor) &&
        chargerMatches(poi, types, unlisted),
    );
    const timed = untracked(this.detours);
    return spread(near).sort((a, b) => Number(timed.has(b.poi.id)) - Number(timed.has(a.poi.id)));
  });

  private readonly page = computed(() => this.eligible().slice(0, this.limit()));

  private readonly pending = computed(() => {
    const detours = this.detours();
    return this.page().filter(({ poi, anchors }) => detours.get(poi.id)?.anchors !== anchors);
  });
  readonly timingCount = computed(() => (this.timingError() ? 0 : this.pending().length));

  private readonly timed = computed<Result[]>(() => {
    const detours = this.detours();
    const stops = this.stopPlaces();
    return this.page().map((candidate) => ({
      ...candidate,
      detourSeconds: detours.get(candidate.poi.id)?.seconds ?? undefined,
      added: stops.has(place(candidate.poi.location)),
    }));
  });

  /** Places within the detour limit, in driving order. */
  readonly results = computed(() => {
    const max = this.maxDetourSeconds();
    const detours = this.detours();
    const failed = this.timingError();
    return this.timed()
      .filter(({ added, detourSeconds: seconds, poi }) => {
        if (added) return true;
        // Timed with no road there.
        if (detours.get(poi.id)?.seconds === null) return false;
        return seconds === undefined ? failed : seconds <= max;
      })
      .sort((a, b) => a.leg - b.leg || a.fromPreviousMeters - b.fromPreviousMeters);
  });

  /** Timed places left out for being too far to drive to. */
  readonly tooFar = computed(() => {
    const pending = this.timingError() ? 0 : this.pending().length;
    return this.page().length - pending - this.results().length;
  });
  readonly hasMore = computed(() => this.eligible().length > this.limit());

  /** Chargers found but hidden by the charger-type filter. */
  readonly filteredOut = computed(() => {
    if (!this.categories().includes('charging')) return 0;
    const types = this.chargerTypes();
    const unlisted = this.unlistedChargers();
    return (this.current()?.pois ?? []).filter((poi) => !chargerMatches(poi, types, unlisted))
      .length;
  });

  /** Chosen categories that the last search did not ask for. */
  readonly unsearched = computed(() => {
    const searched = this.current()?.categories;
    return searched ? this.categories().filter((category) => !searched.includes(category)) : [];
  });

  /** True when the stops have changed in a way other than adding results. */
  readonly routeChanged = computed(() => {
    const search = this.current();
    const trip = this.store.trip();
    if (!search || !trip) return false;
    const found = new Set(search.pois.map(({ location }) => place(location)));
    const before = new Set(search.stops);
    const now = trip.stops
      .map(({ location }) => place(location))
      .filter((at) => before.has(at) || !found.has(at));
    return search.roundTrip !== trip.settings.roundTrip || now.join() !== search.stops.join();
  });

  /** False while the route is being recalculated, when a result's place in it is unknown. */
  readonly canAdd = computed(() => this.route.route() !== null);

  constructor() {
    const tripId = linkedSignal<string | undefined, string | undefined>({
      source: () => this.store.trip()?.id,
      computation: (id, previous) => id ?? previous?.value,
    });
    effect(() => {
      tripId();
      untracked(() => this.reset());
    });
    effect(() => {
      if (this.pending().length && !this.timingError()) untracked(() => void this.time());
    });
  }

  async find(): Promise<void> {
    const trip = this.store.trip();
    const section = this.sections()[this.section()];
    if (!trip || !section || !this.categories().length) return;
    // One search at a time: a repeated press must not send the server a second query.
    if (this.status() === 'loading') return;
    this.reset();
    const search: Search = {
      tripId: trip.id,
      status: 'loading',
      pois: [],
      truncated: [],
      incomplete: false,
      categories: this.categories(),
      bufferMeters: Number(this.bufferMiles()) * METERS_PER_MILE,
      stops: trip.stops.map(({ location }) => place(location)),
      roundTrip: trip.settings.roundTrip,
    };
    this.search.set(search);
    const { signal } = this.searching;
    try {
      const { categories, bufferMeters } = search;
      const found = await this.pois.search(
        { path: section.path, bufferMeters, categories },
        { signal },
      );
      if (!signal.aborted) this.search.set({ ...search, ...found, status: 'done' });
    } catch (error) {
      if (!signal.aborted) {
        this.search.set({ ...search, status: 'error', error: describeError(error) });
      }
    }
  }

  showMore(): void {
    this.limit.update((limit) => limit + PAGE_SIZE);
  }

  retryTiming(): void {
    this.timingError.set(false);
  }

  /** Inserts the place into the leg it lies along. */
  add({ poi, leg, added }: Result): void {
    if (added || !this.canAdd()) return;
    const stop = {
      name: poi.name.slice(0, TRIP_LIMITS.name),
      location: poi.location,
      // An electric vehicle added here is charged here.
      ...(poi.category === 'charging' && this.vehicle()?.kind === 'electric'
        ? { refuel: true }
        : {}),
    };
    const links = poi.website ? [{ id: createId(), url: poi.website }] : [];
    try {
      this.store.addStop({ ...stop, links }, leg + 1);
    } catch (error) {
      // A website the trip will not hold is no reason to lose the stop.
      if (!(error instanceof TripDataError) || !links.length) throw error;
      this.store.addStop(stop, leg + 1);
    }
  }

  private reset(): void {
    this.searching.abort();
    this.searching = new AbortController();
    this.timing?.abort();
    this.timing = null;
    this.search.set(null);
    this.detours.set(new Map());
    this.limit.set(PAGE_SIZE);
    this.timingError.set(false);
    this.selectedId.set(null);
  }

  /** Times what is pending, one group of neighbouring places at a time. */
  private async time(): Promise<void> {
    if (this.timing) return;
    const run = (this.timing = new AbortController());
    try {
      for (let pending = this.pending(); pending.length; pending = this.pending()) {
        const { anchors } = pending[0];
        const group = pending.filter((c) => c.anchors === anchors).slice(0, MATRIX_GROUP);
        const seconds = await detourSeconds(this.routing, group, run.signal);
        if (run.signal.aborted) return;
        this.detours.update((known) => {
          const next = new Map(known);
          group.forEach(({ poi }, i) => next.set(poi.id, { anchors, seconds: seconds[i] }));
          return next;
        });
      }
    } catch {
      if (!run.signal.aborted) this.timingError.set(true);
    } finally {
      if (this.timing === run) this.timing = null;
    }
  }
}

function describeError(error: unknown): string {
  switch (error instanceof ProviderError ? error.code : undefined) {
    case 'rate-limited':
    case 'timeout':
    case 'unavailable':
      return 'The map data service is busy. Wait a moment, then search again.';
    case 'network':
      return 'The map data service could not be reached.';
    default:
      return 'The search failed.';
  }
}
