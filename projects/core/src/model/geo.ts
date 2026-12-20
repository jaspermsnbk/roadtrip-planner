export interface LngLat {
  readonly lng: number;
  readonly lat: number;
}

/** GeoJSON position, `[lng, lat]`. Used for line geometry. */
export type Position = readonly [lng: number, lat: number];

export function toPosition({ lng, lat }: LngLat): Position {
  return [lng, lat];
}

export function fromPosition([lng, lat]: Position): LngLat {
  return { lng, lat };
}

const EARTH_RADIUS_METERS = 6_371_008.8;

/** Great-circle distance. */
export function haversineMeters(a: LngLat, b: LngLat): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const h =
    Math.sin(radians(b.lat - a.lat) / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}
