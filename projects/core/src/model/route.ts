import type { Position } from './geo';

/** The drive between two consecutive waypoints. */
export interface RouteLeg {
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly geometry: readonly Position[];
  readonly hasTolls: boolean;
  /** Length of the tolled part, when the router can tell. May be an upper bound. */
  readonly tollDistanceMeters?: number;
}

export interface RouteResult {
  /** `waypoints - 1` legs, or `waypoints` legs for a round trip (the last returns to the start). */
  readonly legs: readonly RouteLeg[];
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly geometry: readonly Position[];
  readonly hasTolls: boolean;
}
