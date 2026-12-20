import type { LngLat } from '../model/geo';
import type { Stop } from '../model/trip';
import type { Schedule } from './schedule';

/** A stop, or a suggested overnight between stops. */
export interface DayWaypoint {
  readonly name: string;
  readonly location: LngLat;
}

export interface DayWaypoints {
  /** The stops in driving order, with each suggested overnight where it falls. */
  readonly points: readonly DayWaypoint[];
  /** Indexes in `points` where a day ends, as `navigationLinks` takes them. */
  readonly dayEnds: readonly number[];
}

/**
 * The route cut into the schedule's days, for hand-off to other apps. Without days (no route yet)
 * they end at the stops marked `overnight`.
 */
export function dayWaypoints(stops: readonly Stop[], { days }: Schedule): DayWaypoints {
  const points: DayWaypoint[] = [];
  const dayEnds: number[] = [];
  stops.forEach((stop, index) => {
    points.push(stop);
    const here = days.filter(({ night }) => night?.stopId === stop.id);
    if (here.length || (!days.length && stop.overnight)) dayEnds.push(points.length - 1);
    for (const { number, night } of days) {
      if (night && !night.stopId && night.legIndex === index) {
        dayEnds.push(points.length);
        points.push({ name: `Suggested overnight ${number}`, location: night.location });
      }
    }
  });
  return { points, dayEnds };
}
