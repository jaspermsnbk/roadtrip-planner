import {
  haversineMeters,
  fromPosition,
  toPosition,
  type LngLat,
  type Position,
} from '../model/geo';
import type { RouteLeg } from '../model/route';

/** A place on the route, by leg and by the driving done to get there. */
export interface RoutePoint {
  /** `legs[legIndex]` starts at `stops[legIndex]`. */
  readonly legIndex: number;
  /** Share of the leg's drive time already done, 0 to 1. */
  readonly legFraction: number;
  readonly location: LngLat;
  /** Driving from the start of the route. */
  readonly routeDriveSeconds: number;
}

/** Longitude difference the short way round. */
const turn = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;

function between(a: Position, b: Position, t: number): LngLat {
  return { lng: turn(a[0] + turn(b[0] - a[0]) * t), lat: a[1] + (b[1] - a[1]) * t };
}

const measured = new WeakMap<readonly Position[], Float64Array>();

/**
 * Meters from the start of the line to each of its points. Kept per line, which must not change:
 * a long trip asks for many points along the same leg.
 */
function distances(line: readonly Position[]): Float64Array {
  let cumulative = measured.get(line);
  if (!cumulative) {
    cumulative = new Float64Array(line.length);
    for (let i = 1; i < line.length; i++) {
      cumulative[i] =
        cumulative[i - 1] + haversineMeters(fromPosition(line[i - 1]), fromPosition(line[i]));
    }
    measured.set(line, cumulative);
  }
  return cumulative;
}

/** The point a share of the way along a leg, taking its speed as even. */
export function pointAlongLeg(leg: RouteLeg, fraction: number): LngLat {
  const line = leg.geometry;
  const cumulative = distances(line);
  const target = (cumulative.at(-1) ?? 0) * Math.min(1, Math.max(0, fraction));
  // The first point at or past the target that is also past the start ends the wanted segment.
  let low = 1;
  let high = line.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cumulative[middle] >= target && cumulative[middle] > 0) high = middle;
    else low = middle + 1;
  }
  if (low >= line.length) return fromPosition(line[line.length - 1]);
  const from = cumulative[low - 1];
  return between(line[low - 1], line[low], (target - from) / (cumulative[low] - from));
}

/** The part of a leg between two shares of the way, `from` < `to`, taking its speed as even. */
export function sliceLeg(leg: RouteLeg, from: number, to: number): RouteLeg {
  if (from <= 0 && to >= 1) return leg;
  const cumulative = distances(leg.geometry);
  const total = cumulative.at(-1) ?? 0;
  const inside = leg.geometry.filter(
    (_, i) => cumulative[i] > total * from && cumulative[i] < total * to,
  );
  const share = to - from;
  return {
    distanceMeters: leg.distanceMeters * share,
    durationSeconds: leg.durationSeconds * share,
    geometry: [toPosition(pointAlongLeg(leg, from)), ...inside, toPosition(pointAlongLeg(leg, to))],
    hasTolls: leg.hasTolls,
  };
}

/** The point reached after this much driving, clamped to the route. `legs` must not be empty. */
export function locateDriveTime(legs: readonly RouteLeg[], routeDriveSeconds: number): RoutePoint {
  let before = 0;
  let legIndex = 0;
  while (
    legIndex < legs.length - 1 &&
    routeDriveSeconds > before + legs[legIndex].durationSeconds
  ) {
    before += legs[legIndex].durationSeconds;
    legIndex++;
  }
  const { durationSeconds } = legs[legIndex];
  const done = Math.min(durationSeconds, Math.max(0, routeDriveSeconds - before));
  const legFraction = durationSeconds ? done / durationSeconds : 0;
  return {
    legIndex,
    legFraction,
    location: pointAlongLeg(legs[legIndex], legFraction),
    routeDriveSeconds: before + done,
  };
}

/**
 * The point of the route nearest to `location`, looking only between two drive times (so that a
 * route that doubles back picks the intended pass). `legs` must not be empty.
 */
export function nearestRoutePoint(
  legs: readonly RouteLeg[],
  location: LngLat,
  fromSeconds = 0,
  toSeconds = Infinity,
): RoutePoint {
  // Flat projection around the point: good enough to compare distances to nearby segments.
  const scale = Math.cos((location.lat * Math.PI) / 180);
  const flat = ([lng, lat]: Position) => [turn(lng - location.lng) * scale, lat - location.lat];
  let best = { distance: Infinity, seconds: fromSeconds };
  let before = 0;
  for (const leg of legs) {
    const cumulative = distances(leg.geometry);
    const total = cumulative.at(-1) ?? 0;
    for (let i = 0; i < leg.geometry.length - 1; i++) {
      const done = cumulative[i];
      const length = cumulative[i + 1] - done;
      const seconds = (meters: number) =>
        before + (total ? (meters / total) * leg.durationSeconds : 0);
      const [ax, ay] = flat(leg.geometry[i]);
      const [bx, by] = flat(leg.geometry[i + 1]);
      const [dx, dy] = [bx - ax, by - ay];
      const square = dx * dx + dy * dy;
      const t = square ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / square)) : 0;
      // Held within the wanted stretch of the route.
      const at = Math.min(toSeconds, Math.max(fromSeconds, seconds(done + length * t)));
      const span = seconds(done + length) - seconds(done);
      const held = span ? Math.min(1, Math.max(0, (at - seconds(done)) / span)) : t;
      const distance = Math.hypot(ax + dx * held, ay + dy * held);
      const inside = seconds(done + length) >= fromSeconds && seconds(done) <= toSeconds;
      if (inside && distance < best.distance) best = { distance, seconds: at };
    }
    before += leg.durationSeconds;
  }
  return locateDriveTime(legs, best.seconds);
}
