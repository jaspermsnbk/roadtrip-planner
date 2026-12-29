import { ProviderError } from '../providers/provider-error';
import type {
  Departure,
  RequestOptions,
  TrafficEstimate,
  TrafficProvider,
  TrafficRequest,
} from '../providers/types';

/** `[from hour, to hour, factor]`; other hours are 1. */
type Band = readonly [number, number, number];

const WORKDAY: readonly Band[] = [
  [7, 9, 1.25],
  [9, 16, 1.1],
  [16, 19, 1.3],
  [19, 22, 1.05],
];
const FRIDAY: readonly Band[] = [
  [7, 9, 1.2],
  [9, 14, 1.1],
  [14, 20, 1.35],
  [20, 22, 1.1],
];
const SATURDAY: readonly Band[] = [[10, 18, 1.15]];
const SUNDAY: readonly Band[] = [
  [10, 14, 1.1],
  [14, 20, 1.25],
];
/** Indexed as `Date.getUTCDay`: Sunday first. */
const WEEK = [SUNDAY, WORKDAY, WORKDAY, WORKDAY, WORKDAY, FRIDAY, SATURDAY];
/** A trip without a date is taken to set off on a Tuesday. */
const UNDATED_WEEKDAY = 2;

const STEP_SECONDS = 15 * 60;

/**
 * An offline guess from the time of day and day of the week alone: fixed multipliers on the router's
 * drive time, applied as the clock moves on. It knows nothing about the roads or about any traffic
 * measured on them.
 */
export class RuleOfThumbTrafficProvider implements TrafficProvider {
  async adjust(
    { legs, departures }: TrafficRequest,
    options?: RequestOptions,
  ): Promise<TrafficEstimate> {
    if (options?.signal?.aborted) throw new ProviderError('aborted', 'Request aborted');
    return {
      legDurationsSeconds: legs.map((leg, i) => adjusted(leg.durationSeconds, departures[i])),
      estimated: true,
      source: 'Rule of thumb for the departure time, not traffic data',
    };
  }
}

function adjusted(seconds: number, { date, time }: Departure): number {
  const weekday = date ? new Date(`${date}T00:00:00Z`).getUTCDay() : UNDATED_WEEKDAY;
  const [hours, minutes] = time.split(':').map(Number);
  const start = (weekday * 24 + hours) * 3600 + minutes * 60;
  let total = 0;
  for (let left = seconds; left > 0; left -= STEP_SECONDS) {
    const now = start + total;
    const hour = (now / 3600) % 24;
    const band = WEEK[Math.floor(now / 86_400) % 7].find(([from, to]) => hour >= from && hour < to);
    total += Math.min(left, STEP_SECONDS) * (band?.[2] ?? 1);
  }
  return total;
}
