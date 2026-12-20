import type { LngLat } from '../model/geo';
import type { RouteLeg } from '../model/route';
import type { Stop, TripSettings } from '../model/trip';
import { pointAlongLeg } from '../schedule/geometry';

/** A stop for fuel is suggested once this share of the range is used. */
export const REFUEL_AT = 0.9;
/**
 * One is needed only past this share. The gap keeps a stop added at a suggestion, whose new route
 * may be a little longer, from raising another just before it.
 */
export const REFUEL_NEEDED_PAST = 0.95;
/** A suggestion this near the start of a leg is at its stop: a new one there would double it. */
const AT_STOP_METERS = 1000;
/** A bound for absurd inputs, such as a one-mile range across a continent. */
export const MAX_REFUEL_SUGGESTIONS = 200;

/** A place to fill up, or recharge, before the range runs out. */
export interface RefuelSuggestion {
  /** On `legs[legIndex]`, which starts at `stops[legIndex]`. */
  readonly legIndex: number;
  readonly location: LngLat;
  /** Along the route, from the start. */
  readonly distanceMeters: number;
  /** True when the place is `stops[legIndex]` itself: fill up there before driving on. */
  readonly atStop: boolean;
}

export interface RefuelPlan {
  /** Indexes of the legs that are longer than the whole range. */
  readonly longLegs: readonly number[];
  /** In driving order. */
  readonly suggestions: readonly RefuelSuggestion[];
  /** True when the suggestions stopped at `MAX_REFUEL_SUGGESTIONS`. */
  readonly truncated: boolean;
}

export interface RefuelInput {
  /** In driving order. */
  readonly stops: readonly Stop[];
  /** `legs[i]` starts at `stops[i]`: `stops.length - 1` of them, or `stops.length` for a loop. */
  readonly legs: readonly RouteLeg[];
  readonly settings: Pick<TripSettings, 'roundTrip'>;
  /** Distance on a full tank or charge. */
  readonly rangeMeters: number;
}

/**
 * Where to fill up along a routed trip. It assumes a full tank at the start, filled again at every
 * stop marked `refuel` and at every suggestion, and nowhere else.
 *
 * Returns an empty plan when `legs` does not match `stops` or the range is not above 0.
 */
export function planRefuels({ stops, legs, settings, rangeMeters }: RefuelInput): RefuelPlan {
  const longLegs: number[] = [];
  const suggestions: RefuelSuggestion[] = [];
  const legCount = settings.roundTrip ? stops.length : stops.length - 1;
  let truncated = false;
  if (stops.length < 2 || legs.length !== legCount || !(rangeMeters > 0)) {
    return { longLegs, suggestions, truncated };
  }

  let driven = 0;
  let sinceFill = 0;
  legs.forEach((leg, legIndex) => {
    const length = leg.distanceMeters;
    if (length > rangeMeters) longLegs.push(legIndex);
    if (stops[legIndex].refuel) sinceFill = 0;
    let done = 0;
    while (sinceFill + length - done > rangeMeters * REFUEL_NEEDED_PAST) {
      if (suggestions.length === MAX_REFUEL_SUGGESTIONS) {
        truncated = true;
        break;
      }
      let ahead = Math.max(0, rangeMeters * REFUEL_AT - sinceFill);
      // Only reached with fuel used, so never at the start of the trip.
      const atStop = done === 0 && legIndex > 0 && ahead < AT_STOP_METERS;
      if (atStop) ahead = 0;
      done += ahead;
      suggestions.push({
        atStop,
        legIndex,
        location: pointAlongLeg(leg, done / length),
        distanceMeters: driven + done,
      });
      sinceFill = 0;
    }
    sinceFill += length - done;
    driven += length;
  });
  return { longLegs, suggestions, truncated };
}
