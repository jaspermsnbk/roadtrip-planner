import type { RouteLeg } from '../model/route';
import type { Stop, TripSettings } from '../model/trip';
import { pointAlongLeg, type RoutePoint } from './geometry';

/**
 * A night the traveler chose may stretch its day this far past the drive limit; a farther one gets a
 * suggested overnight on the way.
 */
export const OVERNIGHT_GRACE_SECONDS = 2 * 60 * 60;

/** Excess too small to show, and not worth a day break. */
const SLACK_SECONDS = 30;

const DAY_MINUTES = 24 * 60;

export type ScheduleSettings = Pick<
  TripSettings,
  'roundTrip' | 'maxDriveMinutesPerDay' | 'dayStartTime' | 'departureDate'
>;

export interface ScheduleInput {
  /** In driving order. */
  readonly stops: readonly Stop[];
  /** `legs[i]` starts at `stops[i]`: `stops.length - 1` of them, or `stops.length` for a loop. */
  readonly legs: readonly RouteLeg[];
  readonly settings: ScheduleSettings;
}

/*
 * Clock times are minutes after 00:00 on the first day, so they keep growing: 1500 is 01:00 on the
 * second day. They may be fractional.
 */

/** A stop as passed on one day. */
export interface Visit {
  readonly stopId: string;
  readonly stopIndex: number;
  /** Null for the start of the trip. */
  readonly arrivalMinutes: number | null;
  /** After the visit. Null at the end of the trip. */
  readonly departureMinutes: number | null;
}

/** Where a day ends and the traveler sleeps. */
export interface Night extends RoutePoint {
  /** The stop slept at, or null for a suggested point along `legs[legIndex]`. */
  readonly stopId: string | null;
  /** True for a stop marked `overnight`; false for a suggestion made by the drive limit. */
  readonly chosen: boolean;
  /**
   * True when the visit at the stop runs past the next day's start, which ends the day there
   * whether or not the stop is also chosen or at the drive limit.
   */
  readonly longVisit: boolean;
}

export interface Day {
  /** From 1. */
  readonly number: number;
  /** Calendar days after the departure date; more than `number - 1` after a long stay. */
  readonly dayOffset: number;
  /** `YYYY-MM-DD`, or null when the trip has no departure date. */
  readonly date: string | null;
  /** Setting off: `dayStartTime`, or on day 1 once the visit at the start stop is over. */
  readonly startMinutes: number;
  /** Arrival where the day ends: the overnight, or the end of the trip. */
  readonly arrivalMinutes: number;
  /** Driving done before this day. */
  readonly startDriveSeconds: number;
  readonly driveSeconds: number;
  readonly distanceMeters: number;
  /** Driving beyond the daily limit, 0 within it. Only a chosen night causes this. */
  readonly overLimitSeconds: number;
  /**
   * Stops passed this day, in order. The start is in day 1; a stop slept at is in the day it ends;
   * a loop's return to the start is the last day's last visit (`stopIndex` 0).
   */
  readonly visits: readonly Visit[];
  /** Null on the last day. */
  readonly night: Night | null;
}

export interface Schedule {
  readonly days: readonly Day[];
}

function clockMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Splits a routed trip into days. A day ends at a stop marked `overnight`, where its driving
 * reaches `maxDriveMinutesPerDay`, or at a stop whose visit runs past the next day's start. Visit
 * durations move the clock but do not count as driving. The next day starts at the first
 * `dayStartTime` after the previous one has ended. A visit at the start stop delays day 1 and ends
 * no day.
 *
 * Returns no days for fewer than two stops, or when `legs` does not match `stops`.
 */
export function scheduleTrip({ stops, legs, settings }: ScheduleInput): Schedule {
  const legCount = settings.roundTrip ? stops.length : stops.length - 1;
  if (stops.length < 2 || legs.length !== legCount) return { days: [] };

  const limit = Math.max(1, settings.maxDriveMinutesPerDay) * 60;
  const dayStart = clockMinutes(settings.dayStartTime);
  const days: Day[] = [];

  let legIndex = 0;
  let fraction = 0;
  let routeDrive = 0;
  let number = 1;
  let clock = dayStart + stops[0].visitMinutes;
  let startMinutes = clock;
  let dayOffset = Math.floor(clock / DAY_MINUTES);
  let startDrive = 0;
  let drive = 0;
  let distance = 0;
  let visits: Visit[] = [
    { stopId: stops[0].id, stopIndex: 0, arrivalMinutes: null, departureMinutes: clock },
  ];

  /** The driving this day may do: the limit, or a little more to reach a chosen night. */
  const budgetFromHere = () => {
    let ahead = -legs[legIndex].durationSeconds * fraction;
    for (let i = legIndex; i < legs.length - 1; i++) {
      ahead += legs[i].durationSeconds;
      if (ahead > limit + OVERNIGHT_GRACE_SECONDS + SLACK_SECONDS) break;
      if (stops[i + 1].overnight) return Math.max(limit, ahead);
    }
    return limit;
  };
  let budget = budgetFromHere();

  const closeDay = (arrivalMinutes: number, night: Night | null) => {
    days.push({
      number,
      dayOffset,
      date: settings.departureDate && addDays(settings.departureDate, dayOffset),
      startMinutes,
      arrivalMinutes,
      startDriveSeconds: startDrive,
      driveSeconds: drive,
      distanceMeters: distance,
      overLimitSeconds: drive > limit + SLACK_SECONDS ? drive - limit : 0,
      visits,
      night,
    });
  };

  const sleep = (arrivalMinutes: number, night: Night) => {
    closeDay(arrivalMinutes, night);
    number++;
    dayOffset = Math.max(dayOffset + 1, Math.ceil((clock - dayStart) / DAY_MINUTES));
    clock = dayOffset * DAY_MINUTES + dayStart;
    startMinutes = clock;
    startDrive = routeDrive;
    drive = 0;
    distance = 0;
    visits = [];
    budget = budgetFromHere();
  };

  const advance = (seconds: number, meters: number) => {
    drive += seconds;
    routeDrive += seconds;
    distance += meters;
    clock += seconds / 60;
  };

  while (legIndex < legs.length) {
    const leg = legs[legIndex];
    const remaining = leg.durationSeconds * (1 - fraction);
    const room = Math.max(0, budget - drive);
    if (remaining > room + SLACK_SECONDS) {
      const part = room / leg.durationSeconds;
      fraction += part;
      advance(room, leg.distanceMeters * part);
      sleep(clock, {
        legIndex,
        legFraction: fraction,
        location: pointAlongLeg(leg, fraction),
        routeDriveSeconds: routeDrive,
        stopId: null,
        chosen: false,
        longVisit: false,
      });
      continue;
    }

    advance(remaining, leg.distanceMeters * (1 - fraction));
    const stopIndex = (legIndex + 1) % stops.length;
    const stop = stops[stopIndex];
    const last = legIndex === legs.length - 1;
    const arrival = clock;
    if (!last) clock += stop.visitMinutes;
    visits.push({
      stopId: stop.id,
      stopIndex,
      arrivalMinutes: arrival,
      departureMinutes: last ? null : clock,
    });
    legIndex++;
    fraction = 0;
    if (last) {
      closeDay(arrival, null);
      continue;
    }
    const longVisit = stop.visitMinutes > 0 && clock >= (dayOffset + 1) * DAY_MINUTES + dayStart;
    if (stop.overnight || longVisit || budget - drive <= SLACK_SECONDS) {
      sleep(arrival, {
        legIndex: legIndex - 1,
        legFraction: 1,
        location: stop.location,
        routeDriveSeconds: routeDrive,
        stopId: stop.id,
        chosen: stop.overnight,
        longVisit,
      });
    }
  }
  return { days };
}
