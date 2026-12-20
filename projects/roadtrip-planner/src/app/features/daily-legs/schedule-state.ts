import { computed, effect, inject, linkedSignal, Service, signal, untracked } from '@angular/core';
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
import { formatDistance } from '../route-builder/format';
import { RouteState, type RouteStatus } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';
import { formatClock } from './format';

/** How far one press of "earlier" or "later" moves a night. */
export const NIGHT_STEP_SECONDS = 30 * 60;

const PLACEHOLDER = 'Overnight';

/** Kept clear of the farthest a night may be, so that rerouting does not tip it over. */
const MARGIN_SECONDS = 60;

/** A night just moved, waiting for the new route. */
interface Move {
  readonly tripId: string;
  readonly day: number;
  /** The stop now holding the night. */
  readonly stopId: string;
  readonly text: string;
  /** It may be moved back once. */
  readonly corrected: boolean;
}

/** A stop that only marks where to sleep, so it can be moved rather than replaced. */
function isOnlyOvernight(stop: Stop): boolean {
  const { overnight, name, note, visitMinutes, links, costs, refuel, charge } = stop;
  return (
    overnight &&
    !refuel &&
    !charge &&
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

  /** The open trip's id; unchanged while it is briefly null during a switch. */
  private readonly tripId = computed(() => this.store.trip()?.id);
  private readonly message = linkedSignal({ source: this.tripId, computation: () => '' });
  /** What the last move of a night did. */
  readonly announcement = this.message.asReadonly();
  private readonly pending = linkedSignal<string | undefined, Move | null>({
    source: this.tripId,
    computation: () => null,
  });

  constructor() {
    effect(() => {
      const move = this.pending();
      const schedule = this.current();
      if (move && schedule) untracked(() => this.settle(move, schedule));
    });
  }

  canMoveEarlier(day: Day): boolean {
    return !!day.night && day.driveSeconds > NIGHT_STEP_SECONDS;
  }

  canMoveLater(day: Day): boolean {
    const trip = this.store.trip();
    const route = this.route.route();
    // A long visit ends the day at its stop: there is no later.
    if (!day.night || day.night.longVisit || !trip || !route) return false;
    const limit = trip.settings.maxDriveMinutesPerDay * 60;
    const target = day.night.routeDriveSeconds + NIGHT_STEP_SECONDS;
    return (
      target < Math.min(route.durationSeconds, this.nextLongVisit(day)) &&
      day.driveSeconds + NIGHT_STEP_SECONDS <= limit + OVERNIGHT_GRACE_SECONDS
    );
  }

  /** How far along the route the next day is cut short by a long visit; a night stays before it. */
  private nextLongVisit(day: Day): number {
    const night = this.current()?.days[day.number]?.night;
    return night?.longVisit ? night.routeDriveSeconds : Infinity;
  }

  /** Marks a suggested night as chosen, adding a stop there if it is not at one. */
  keep(dayNumber: number): void {
    const found = this.night(dayNumber);
    if (!found || found.night.chosen) return;
    const { night, trip } = found;
    let { stopId } = night;
    if (stopId) this.store.updateStop(stopId, { overnight: true });
    else stopId = this.addNight(night.legIndex, night.location);
    this.await(trip.id, dayNumber, stopId, `Kept the overnight for day ${dayNumber}.`);
  }

  /** Moves a night by half an hour of driving along the route. */
  shift(dayNumber: number, direction: -1 | 1): void {
    const found = this.night(dayNumber);
    if (!found) return;
    const { day, night, trip } = found;
    if (!(direction < 0 ? this.canMoveEarlier(day) : this.canMoveLater(day))) return;
    const target = night.routeDriveSeconds + direction * NIGHT_STEP_SECONDS;
    const point = locateDriveTime(this.route.route()!.legs, target);
    const stopId = this.move(trip, night.stopId, point.legIndex, point.location);
    const way = direction < 0 ? 'earlier' : 'later';
    this.await(
      trip.id,
      dayNumber,
      stopId,
      `Moved the day ${dayNumber} overnight 30 minutes ${way}.`,
    );
  }

  /**
   * A night dragged on the map to `location`. One dragged farther along than a day may go (or back
   * to where it starts) is put on the route at that bound. Returns false if it cannot move now.
   */
  drop(dayNumber: number, { lng, lat }: LngLat): boolean {
    const found = this.night(dayNumber);
    if (!found) return false;
    const { day, night, trip, schedule } = found;
    const { legs, durationSeconds } = this.route.route()!;
    // The map repeats the world sideways.
    let location = { lng: ((((lng + 180) % 360) + 360) % 360) - 180, lat };
    const next = schedule.days[dayNumber];
    // Its place in the stop order is that of the nearest part of this day or the next.
    let near = nearestRoutePoint(
      legs,
      location,
      day.startDriveSeconds,
      next.startDriveSeconds + next.driveSeconds,
    );
    if (night.longVisit && near.routeDriveSeconds > night.routeDriveSeconds - MARGIN_SECONDS) {
      this.say(
        `The day ${dayNumber} overnight cannot move later: the visit there runs into the next day.`,
      );
      return false;
    }
    const first = day.startDriveSeconds + Math.min(NIGHT_STEP_SECONDS, day.driveSeconds);
    const bound = night.longVisit ? night.routeDriveSeconds : this.nextLongVisit(day);
    const last = Math.max(
      first,
      Math.min(this.farthest(trip, day), Math.min(durationSeconds, bound) - MARGIN_SECONDS),
    );
    let text = `Moved the day ${dayNumber} overnight.`;
    if (near.routeDriveSeconds < first || near.routeDriveSeconds > last) {
      const tooFar = near.routeDriveSeconds > last;
      near = locateDriveTime(legs, tooFar ? last : first);
      location = near.location;
      text += tooFar
        ? ' That was too far for one day, so it is as far along the route as it can go.'
        : ' That was too early for this day, so it is as near the start as it can go.';
    }
    const stopId = this.move(trip, night.stopId, near.legIndex, location);
    this.await(trip.id, dayNumber, stopId, text);
    return true;
  }

  /** The most driving, from the start of the route, at which this day may still end. */
  private farthest(trip: Trip, day: Day): number {
    const limit = trip.settings.maxDriveMinutesPerDay * 60;
    return day.startDriveSeconds + limit + OVERNIGHT_GRACE_SECONDS - MARGIN_SECONDS;
  }

  private await(tripId: string, day: number, stopId: string, text: string): void {
    this.message.set('');
    this.pending.set({ tripId, day, stopId, text, corrected: false });
  }

  /** Once the new route is in: moves back a night that a detour put out of reach, then reports. */
  private settle(move: Move, schedule: Schedule): void {
    const trip = this.store.trip();
    const day = schedule.days[move.day - 1];
    if (trip?.id !== move.tripId) return;
    if (!day) {
      this.pending.set(null);
      this.say(move.text);
      return;
    }
    const index = trip.stops.findIndex(({ id }) => id === move.stopId);
    const stop = trip.stops[index];
    if (!move.corrected && stop && isOnlyOvernight(stop) && day.night?.stopId !== stop.id) {
      const { legs } = this.route.route()!;
      const drive = legs.slice(0, index).reduce((sum, leg) => sum + leg.durationSeconds, 0);
      const farthest = this.farthest(trip, day);
      if (drive > farthest) {
        const point = locateDriveTime(legs, farthest);
        this.move(trip, stop.id, point.legIndex, point.location);
        const text = `${move.text} The drive there was too long for one day, so it was moved back.`;
        this.pending.set({ ...move, text, corrected: true });
        return;
      }
    }
    this.pending.set(null);
    this.say(`${move.text} ${this.outcome(trip, day)}`);
  }

  private outcome(trip: Trip, day: Day): string {
    const stop = trip.stops.find(({ id }) => id === day.night?.stopId);
    const place = stop && !stop.name.startsWith(PLACEHOLDER) ? ` at ${stop.name}` : '';
    const arrival = formatClock(day.arrivalMinutes, day.dayOffset);
    return `Day ${day.number} now ends${place} at ${arrival}, after ${formatDistance(day.distanceMeters)}.`;
  }

  /** A repeat of the last message differs by a space, so that it is read out again. */
  private say(text: string): void {
    this.message.update((last) => (last === text ? `${text}\u00a0` : text));
  }

  private night(dayNumber: number) {
    const trip = this.store.trip();
    const schedule = this.current();
    const day = schedule?.days[dayNumber - 1];
    return trip && schedule && day?.night ? { trip, schedule, day, night: day.night } : null;
  }

  /** Puts the night at `location`, on leg `legIndex` of the current route. */
  private move(trip: Trip, stopId: string | null, legIndex: number, location: LngLat): string {
    const index = trip.stops.findIndex((stop) => stop.id === stopId);
    const stop = trip.stops[index];
    if (stop && isOnlyOvernight(stop)) {
      this.store.updateStop(stop.id, { location, name: PLACEHOLDER });
      const to = legIndex < index ? legIndex + 1 : legIndex;
      if (to !== index) this.store.moveStop(stop.id, to);
      void this.name(trip.id, stop.id, location);
      return stop.id;
    }
    // A real place stays on the route; only the night leaves it.
    if (stop?.overnight) this.store.updateStop(stop.id, { overnight: false });
    return this.addNight(legIndex, location);
  }

  private addNight(legIndex: number, location: LngLat): string {
    const tripId = this.store.trip()!.id;
    const stopId = this.store.addStop(
      { name: PLACEHOLDER, location, overnight: true },
      legIndex + 1,
    );
    void this.name(tripId, stopId, location);
    return stopId;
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
