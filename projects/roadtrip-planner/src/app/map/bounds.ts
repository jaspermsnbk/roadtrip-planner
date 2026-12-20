import type { LngLat } from '@roadtrip/core';

/**
 * The narrowest `[[west, south], [east, north]]` box around the points, going across the
 * antimeridian when that is shorter. `east` then exceeds 180, which MapLibre takes as it is.
 * Needs at least one point.
 */
export function boundsOf(points: readonly LngLat[]): [[number, number], [number, number]] {
  const lngs = points.map(({ lng }) => lng).sort((a, b) => a - b);
  const lats = points.map(({ lat }) => lat);
  // The box is everything but the widest gap between neighbours, around the world.
  let west = lngs[0];
  let east = lngs[lngs.length - 1];
  let widest = west + 360 - east;
  for (let i = 1; i < lngs.length; i++) {
    if (lngs[i] - lngs[i - 1] > widest) {
      widest = lngs[i] - lngs[i - 1];
      west = lngs[i];
      east = lngs[i - 1] + 360;
    }
  }
  return [
    [west, Math.min(...lats)],
    [east, Math.max(...lats)],
  ];
}

/** Whether a point is in view, also when the view reaches across the antimeridian. */
export function inView(
  bounds: { contains(point: [number, number]): boolean },
  { lng, lat }: LngLat,
): boolean {
  return [lng, lng - 360, lng + 360].some((turned) => bounds.contains([turned, lat]));
}
