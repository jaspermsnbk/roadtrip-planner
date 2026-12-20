import { computed, inject, linkedSignal, Service, signal } from '@angular/core';
import {
  OVERNIGHT_GRACE_SECONDS,
  TRIP_LIMITS,
  locateDriveTime,
  nearestRoutePoint,
  scheduleTrip,
  type Day,
  type LngLat,
  type Schedule,
  type Stop,
  type Trip,
  type Visit,
} from '@roadtrip/core';
import { GEOCODING_PROVIDER } from '../../providers/geocoding.provider';
import { RouteState, type RouteStatus } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';

/** How far one press of "earlier" or "later" moves a night. */
export const NIGHT_STEP_SECONDS = 30 * 60;

const PLACEHOLDER = 'Overnight';

/** A stop that only marks where to sleep, so it can be moved rather than replaced. */
function isOnlyOvernight({ overnight, name, note, visitMinutes, links, costs }: Stop): boolean {
  return (
    overnight &&
    /^Overnight($| near )/.test(name) &&
    !note &&
    !visitMinutes &&
    !links.length &&
    !costs.length
  );
}

/** What one stop sees of the schedule. */
export interface StopDays {
  /** Where the stop is passed, in order; two for the start of a loop. */
  readonly visits: readonly { readonly day: Day; readonly visit: Visit }[];
  /** Days that end on the drive from this stop to the next. */
  readonly nightsAfter: readonly Day[];
}

/** The open trip split into days, and the ways to move its nights. */
@Service()
export class ScheduleState {
  private readonly store = inject(TripStore);
  private readonly route = inject(RouteState);
  private readonly geocoding = inject(GEOCODING_PROVIDER);

  private readonly current = computed<Schedule | null>(() => {
    const trip = this.store.trip();
    const route = this.route.route();
    if (!trip || !route) return null;
    const schedule = scheduleTrip({ stops: trip.stops, legs: route.legs, settings: trip.settings });
    return schedule.days.length ? schedule : null;
  });

  /** Keeps the last days on screen while a changed route loads, so that focus stays put. */
  readonly schedule = linkedSignal<
    { tripId: string | undefined; status: RouteStatus; schedule: Schedule | null },
    Schedule | null
  >({
    source: () => ({
      tripId: this.store.trip()?.id,
      status: this.route.status(),
      schedule: this.current(),
    }),
    computation: ({ tripId, status, schedule }, previous) =>
      schedule ??
      (status === 'loading' && previous?.source.tripId === tripId
        ? (previous?.value ?? null)
        : null),
  });

  /** True while `schedule` is out of date; nights cannot be moved then. */
  readonly stale = computed(() => !this.current());

  readonly byStop = computed<ReadonlyMap<string, StopDays>>(() => {
    const result = new Map<string, { visits: StopDays['visits'][number][]; nightsAfter: Day[] }>();
    const stops = this.store.trip()?.stops ?? [];
    const entry = (id: string) => {
      const found = result.get(id) ?? { visits: [], nightsAfter: [] };
      result.set(id, found);
      return found;
    };
    for (const day of this.schedule()?.days ?? []) {
      for (const visit of day.visits) entry(visit.stopId).visits.push({ day, visit });
      const { night } = day;
      if (night && !night.stopId && stops[night.legIndex]) {
        entry(stops[night.legIndex].id).nightsAfter.push(day);
      }
    }
    return result;
  });

  private readonly message = signal('');
  /** The last change to a night, for screen readers. */
  readonly announcement = this.message.asReadonly();

  canMoveEarlier(day: Day): boolean {
    return !!day.night && day.driveSeconds > NIGHT_STEP_SECONDS;
  }

  canMoveLater(day: Day): boolean {
    const trip = this.store.trip();
    const route = this.route.route();
    if (!day.night || !trip || !route) return false;
    const limit = trip.settings.maxDriveMinutesPerDay * 60;
    return (
      day.night.routeDriveSeconds + NIGHT_STEP_SECONDS < route.durationSeconds &&
      day.driveSeconds + NIGHT_STEP_SECONDS <= limit + OVERNIGHT_GRACE_SECONDS
    );
  }

  /** Marks a suggested night as chosen, adding a stop there if it is not at one. */
  keep(dayNumber: number): void {
    const found = this.night(dayNumber);
    if (!found || found.night.chosen) return;
    const { night } = found;
    if (night.stopId) this.store.updateStop(night.stopId, { overnight: true });
    else this.addNight(night.legIndex, night.location);
    this.message.set(`Kept the overnight for day ${dayNumber}.`);
  }

  /** Moves a night by half an hour of driving along the route. */
  shift(dayNumber: number, direction: -1 | 1): void {
    const found = this.night(dayNumber);
    if (!found) return;
    const { day, night, trip } = found;
    if (!(direction < 0 ? this.canMoveEarlier(day) : this.canMoveLater(day))) return;
    const target = night.routeDriveSeconds + direction * NIGHT_STEP_SECONDS;
    const point = locateDriveTime(this.route.route()!.legs, target);
    this.move(trip, night.stopId, point.legIndex, point.location);
    this.message.set(
      `Moved the day ${dayNumber} overnight 30 minutes ${direction < 0 ? 'earlier' : 'later'}.`,
    );
  }

  /** A night dragged on the map to `location`. Returns false if it cannot move now. */
  drop(dayNumber: number, { lng, lat }: LngLat): boolean {
    const found = this.night(dayNumber);
    if (!found) return false;
    const { day, night, trip, schedule } = found;
    // The map repeats the world sideways.
    const location = { lng: ((((lng + 180) % 360) + 360) % 360) - 180, lat };
    const next = schedule.days[dayNumber];
    // Its place in the stop order is that of the nearest part of this day or the next.
    const near = nearestRoutePoint(
      this.route.route()!.legs,
      location,
      day.startDriveSeconds,
      next.startDriveSeconds + next.driveSeconds,
    );
    this.move(trip, night.stopId, near.legIndex, location);
    this.message.set(`Moved the day ${dayNumber} overnight.`);
    return true;
  }

  private night(dayNumber: number) {
    const trip = this.store.trip();
    const schedule = this.current();
    const day = schedule?.days[dayNumber - 1];
    return trip && schedule && day?.night ? { trip, schedule, day, night: day.night } : null;
  }

  /** Puts the night at `location`, on leg `legIndex` of the current route. */
  private move(trip: Trip, stopId: string | null, legIndex: number, location: LngLat): void {
    const index = trip.stops.findIndex((stop) => stop.id === stopId);
    const stop = trip.stops[index];
    if (stop && isOnlyOvernight(stop)) {
      this.store.updateStop(stop.id, { location, name: PLACEHOLDER });
      const to = legIndex < index ? legIndex + 1 : legIndex;
      if (to !== index) this.store.moveStop(stop.id, to);
      void this.name(trip.id, stop.id, location);
      return;
    }
    // A real place stays on the route; only the night leaves it.
    if (stop?.overnight) this.store.updateStop(stop.id, { overnight: false });
    this.addNight(legIndex, location);
  }

  private addNight(legIndex: number, location: LngLat): void {
    const tripId = this.store.trip()!.id;
    const stopId = this.store.addStop(
      { name: PLACEHOLDER, location, overnight: true },
      legIndex + 1,
    );
    void this.name(tripId, stopId, location);
  }

  private async name(tripId: string, stopId: string, location: LngLat): Promise<void> {
    const place = await this.geocoding.reverse(location).catch(() => null);
    const trip = this.store.trip();
    const stop = trip?.id === tripId ? trip.stops.find(({ id }) => id === stopId) : undefined;
    // Not if it has since moved or been renamed.
    if (!place || stop?.name !== PLACEHOLDER) return;
    if (stop.location.lng !== location.lng || stop.location.lat !== location.lat) return;
    const name = `${PLACEHOLDER} near ${place.name}`.slice(0, TRIP_LIMITS.name);
    this.store.updateStop(stopId, { name });
  }
}
