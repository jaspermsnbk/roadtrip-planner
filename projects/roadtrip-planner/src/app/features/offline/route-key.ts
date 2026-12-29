import type { LngLat } from '@roadtrip/core';

/** Equal for two routes through the same places in the same way. */
export const routeKey = (waypoints: readonly LngLat[], roundTrip: boolean): string =>
  JSON.stringify([roundTrip, waypoints.map(({ lng, lat }) => [lng, lat])]);
