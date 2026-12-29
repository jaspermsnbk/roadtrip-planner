import type { RouteLeg } from '../model/route';
import type { Departure } from '../providers/types';
import { sliceLeg } from '../schedule/geometry';
import type { Day, Schedule } from '../schedule/schedule';

/** A part of one route leg driven on one day. */
export interface Drive {
  /** `Day.number`. */
  readonly day: number;
  readonly leg: RouteLeg;
  readonly departure: Departure;
}

const DAY_MINUTES = 24 * 60;

/** Shorter pieces are rounding leftovers, not drives. */
const MIN_SECONDS = 1;

/**
 * The scheduled driving cut at every stop and every night, each piece with the time it sets off.
 * `legs` are the ones `schedule` was made from.
 */
export function scheduledDrives(
  { days }: Schedule,
  legs: readonly RouteLeg[],
  departureDate: string | null,
): readonly Drive[] {
  return days.flatMap((day) => {
    const end = day.startDriveSeconds + day.driveSeconds;
    const drives: Drive[] = [];
    let before = 0;
    legs.forEach((leg, legIndex) => {
      const from = Math.max(before, day.startDriveSeconds);
      const to = Math.min(before + leg.durationSeconds, end);
      if (to - from >= MIN_SECONDS) {
        const { durationSeconds } = leg;
        drives.push({
          day: day.number,
          leg: sliceLeg(leg, (from - before) / durationSeconds, (to - before) / durationSeconds),
          departure: departure(
            drives.length ? leaving(day, legIndex) : day.startMinutes,
            departureDate,
          ),
        });
      }
      before += leg.durationSeconds;
    });
    return drives;
  });
}

/** When the day's visit at the stop that starts `legs[stopIndex]` ends. */
function leaving(day: Day, stopIndex: number): number {
  const visit = day.visits.find(
    (visit) => visit.stopIndex === stopIndex && visit.departureMinutes !== null,
  );
  return visit?.departureMinutes ?? day.startMinutes;
}

/** `minutes` count from 00:00 of the departure date, as the schedule's do. */
function departure(minutes: number, departureDate: string | null): Departure {
  const total = Math.round(minutes);
  const clock = total % DAY_MINUTES;
  const two = (value: number) => String(value).padStart(2, '0');
  return {
    date:
      departureDate &&
      new Date(
        Date.parse(`${departureDate}T00:00:00Z`) + Math.floor(total / DAY_MINUTES) * 86_400_000,
      )
        .toISOString()
        .slice(0, 10),
    time: `${two(Math.floor(clock / 60))}:${two(clock % 60)}`,
  };
}
