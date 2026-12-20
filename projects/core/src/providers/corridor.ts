import { haversineMeters, type LngLat, type Position } from '../model/geo';

/** Geometry for searching along a route. Planar approximations, good over a corridor's width. */

const METERS_PER_DEGREE = 111_195;

const at = ([lng, lat]: Position): LngLat => ({ lng, lat });

/** Degrees of longitude from `a` to `b`, the short way round. */
const turn = (a: number, b: number) => ((((b - a + 180) % 360) + 360) % 360) - 180;

/** The closest point to `point` on the segment `a`-`b`, as a fraction of it and a distance. */
function toSegment(point: Position, a: Position, b: Position): { t: number; meters: number } {
  const scale = Math.cos((point[1] * Math.PI) / 180);
  const ax = turn(point[0], a[0]) * scale;
  const ay = a[1] - point[1];
  const dx = turn(a[0], b[0]) * scale;
  const dy = b[1] - a[1];
  const square = dx * dx + dy * dy;
  const t = square ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / square)) : 0;
  return { t, meters: Math.hypot(ax + t * dx, ay + t * dy) * METERS_PER_DEGREE };
}

const between = (a: Position, b: Position, t: number): Position => [
  a[0] + turn(a[0], b[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];

/** Douglas-Peucker: drops points that are within `toleranceMeters` of the simplified line. */
export function simplifyPath(path: readonly Position[], toleranceMeters: number): Position[] {
  if (path.length < 3) {
    return [...path];
  }
  const keep = new Set([0, path.length - 1]);
  // A stack rather than recursion: route geometry can be very long.
  const spans: [number, number][] = [[0, path.length - 1]];
  while (spans.length) {
    const [first, last] = spans.pop()!;
    let worst = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const { meters } = toSegment(path[i], path[first], path[last]);
      if (meters > worst) {
        worst = meters;
        index = i;
      }
    }
    if (worst > toleranceMeters) {
      keep.add(index);
      spans.push([first, index], [index, last]);
    }
  }
  return path.filter((_, i) => keep.has(i));
}

export function pathLengthMeters(path: readonly Position[]): number {
  return path.slice(1).reduce((sum, to, i) => sum + haversineMeters(at(path[i]), at(to)), 0);
}

/**
 * Cuts a path into consecutive pieces no longer than `maxMeters` and with no more than
 * `maxPoints` points. Each piece starts where the one before ends.
 */
export function splitPath(
  path: readonly Position[],
  maxMeters: number,
  maxPoints = Infinity,
): Position[][] {
  if (!path.length) {
    return [];
  }
  const pieces: Position[][] = [];
  let piece: Position[] = [path[0]];
  let length = 0;
  const cut = () => {
    pieces.push(piece);
    piece = [piece.at(-1)!];
    length = 0;
  };
  for (const to of path.slice(1)) {
    let from = piece.at(-1)!;
    let meters = haversineMeters(at(from), at(to));
    // The 1 m of slack stops rounding from leaving a sliver.
    while (length + meters > maxMeters + 1) {
      from = between(from, to, (maxMeters - length) / meters);
      piece.push(from);
      cut();
      meters = haversineMeters(at(from), at(to));
    }
    piece.push(to);
    length += meters;
    if (piece.length >= maxPoints) {
      cut();
    }
  }
  if (piece.length > 1 || !pieces.length) {
    pieces.push(piece);
  }
  return pieces;
}

export interface PathProjection {
  /** Straight-line distance from the point to the path. */
  readonly offsetMeters: number;
  /** Distance along the path to the point nearest it. */
  readonly alongMeters: number;
}

/** Measures points against one path. */
export function pathProjector(path: readonly Position[]): (point: LngLat) => PathProjection {
  const starts = [0];
  for (let i = 1; i < path.length; i++) {
    starts.push(starts[i - 1] + haversineMeters(at(path[i - 1]), at(path[i])));
  }
  return ({ lng, lat }) => {
    const point: Position = [lng, lat];
    let offsetMeters = path.length === 1 ? haversineMeters({ lng, lat }, at(path[0])) : Infinity;
    let alongMeters = 0;
    for (let i = 1; i < path.length; i++) {
      const { t, meters } = toSegment(point, path[i - 1], path[i]);
      if (meters < offsetMeters) {
        offsetMeters = meters;
        alongMeters = starts[i - 1] + t * (starts[i] - starts[i - 1]);
      }
    }
    return { offsetMeters, alongMeters };
  };
}

/** The point `meters` along the path, held to its ends. */
export function pointAlong(path: readonly Position[], meters: number): LngLat {
  let left = Math.max(0, meters);
  for (let i = 1; i < path.length; i++) {
    const length = haversineMeters(at(path[i - 1]), at(path[i]));
    if (left <= length && length > 0) {
      return at(between(path[i - 1], path[i], left / length));
    }
    left -= length;
  }
  return at(path.at(-1)!);
}
