import {
  CHARGER_TYPES,
  pathLengthMeters,
  pathProjector,
  pointAlong,
  simplifyPath,
  splitPath,
  type ChargerType,
  type LngLat,
  type Poi,
  type PoiCategory,
  type Position,
  type RouteResult,
  type RoutingProvider,
  type Stop,
} from '@roadtrip/core';
import { formatDistance } from '../route-builder/format';

/** Pure logic of discovery: where places lie along the route, and what their detour costs. */

export const CATEGORY_LABELS: Record<PoiCategory, string> = {
  park: 'Parks',
  viewpoint: 'Viewpoints',
  museum: 'Museums',
  roadside: 'Roadside oddities',
  fuel: 'Gas stations',
  food: 'Food',
  'rest-area': 'Rest areas',
  restroom: 'Restrooms',
  charging: 'EV chargers',
};
export const CHARGER_LABELS: Record<ChargerType, string> = {
  ccs: 'CCS',
  nacs: 'NACS (Tesla)',
  chademo: 'CHAdeMO',
  j1772: 'J1772',
  type2: 'Type 2',
};
export const SIGHTS: readonly PoiCategory[] = ['park', 'viewpoint', 'museum', 'roadside'];
export const PRACTICAL: readonly PoiCategory[] = [
  'fuel',
  'charging',
  'food',
  'rest-area',
  'restroom',
];

/** Whether a place passes the charger-type filter. With no type chosen, every charger does. */
export function chargerMatches(
  { category, connectors }: Poi,
  chosen: readonly ChargerType[],
  unlisted: boolean,
): boolean {
  if (category !== 'charging' || !chosen.length) return true;
  return connectors ? connectors.some((type) => chosen.includes(type)) : unlisted;
}

/** What a charging station's listing says, for showing beside it. */
export function chargerSummary({ connectors, maxKw }: Poi): string {
  const types = connectors
    ? CHARGER_TYPES.filter((type) => connectors.includes(type))
        .map((type) => CHARGER_LABELS[type])
        .join(', ')
    : 'Connector types not listed';
  return maxKw ? `${types} · up to ${maxKw} kW listed` : types;
}

export const METERS_PER_MILE = 1609.344;
/** The most route one search covers, so that a query stays small however long the trip. */
export const SECTION_METERS = 500_000;
/** Places this close along a leg are timed from the same two points of the route. */
const BUCKET_METERS = 80_000;
/** How far before and after its bucket a detour leaves and rejoins the route. */
const MARGIN_METERS = 10_000;
/** Faster than a car gets there off the route, for ruling places out before routing. */
const PREFILTER_METERS_PER_SECOND = 35;
/** With the start of the route, one matrix request stays within 50 locations. */
export const MATRIX_GROUP = 49;

export interface Section {
  readonly label: string;
  readonly path: readonly Position[];
}

export function routeSections(route: RouteResult): Section[] {
  const pieces = splitPath(route.geometry, SECTION_METERS);
  if (pieces.length <= 1) return [{ label: 'Whole route', path: route.geometry }];
  let start = 0;
  return pieces.map((path, i) => {
    const end = start + pathLengthMeters(path);
    const label = `Part ${i + 1}: ${formatDistance(start)} to ${formatDistance(end)}`;
    start = end;
    return { label, path };
  });
}

interface IndexedLeg {
  readonly path: readonly Position[];
  readonly project: ReturnType<typeof pathProjector>;
  /** Driving distance per meter of the simplified line. */
  readonly scale: number;
  readonly from: Stop;
}

export function indexRoute(route: RouteResult, stops: readonly Stop[]): IndexedLeg[] {
  return route.legs.map((leg, i) => {
    const path = simplifyPath(leg.geometry, 100);
    const length = pathLengthMeters(path);
    return {
      path,
      project: pathProjector(path),
      scale: length ? leg.distanceMeters / length : 1,
      from: stops[i],
    };
  });
}

export interface Candidate {
  readonly poi: Poi;
  readonly leg: number;
  readonly bucket: number;
  readonly offsetMeters: number;
  readonly fromPreviousMeters: number;
  readonly previousStop: string;
  /** Where the detour leaves and rejoins the route: nearby, never a distant stop. */
  readonly leave: LngLat;
  readonly rejoin: LngLat;
  /** Identifies `leave` and `rejoin`. */
  readonly anchors: string;
}

export function locate(poi: Poi, legs: readonly IndexedLeg[]): Candidate {
  let leg = 0;
  let best = legs[0].project(poi.location);
  for (let i = 1; i < legs.length; i++) {
    const found = legs[i].project(poi.location);
    if (found.offsetMeters < best.offsetMeters) {
      best = found;
      leg = i;
    }
  }
  const { path, scale, from } = legs[leg];
  const bucket = Math.floor(best.alongMeters / BUCKET_METERS);
  const leave = pointAlong(path, bucket * BUCKET_METERS - MARGIN_METERS);
  const rejoin = pointAlong(path, (bucket + 1) * BUCKET_METERS + MARGIN_METERS);
  return {
    poi,
    leg,
    bucket,
    offsetMeters: best.offsetMeters,
    fromPreviousMeters: best.alongMeters * scale,
    previousStop: from.name,
    leave,
    rejoin,
    anchors: [leave.lng, leave.lat, rejoin.lng, rejoin.lat].join(),
  };
}

/** No place farther than this from the route can be within the detour limit. */
export function reachMeters(maxDetourMinutes: number): number {
  return Math.max(500, (maxDetourMinutes * 60 * PREFILTER_METERS_PER_SECOND) / 2);
}

/**
 * Orders places for timing: in turn from each stretch of road and category, nearest the route
 * first, so that one town's gas stations do not fill the first page.
 */
export function spread(candidates: readonly Candidate[]): Candidate[] {
  const taken = new Map<string, number>();
  return [...candidates]
    .sort((a, b) => a.offsetMeters - b.offsetMeters)
    .map((candidate) => {
      const group = `${candidate.leg}/${candidate.bucket}/${candidate.poi.category}`;
      const turn = taken.get(group) ?? 0;
      taken.set(group, turn + 1);
      return { candidate, turn };
    })
    .sort((a, b) => a.turn - b.turn)
    .map(({ candidate }) => candidate);
}

/**
 * Seconds each place adds: leave to place to rejoin, less leave to rejoin. Null when there is no
 * road. All the candidates must share their anchors.
 */
export async function detourSeconds(
  routing: RoutingProvider,
  group: readonly Candidate[],
  signal: AbortSignal,
): Promise<(number | null)[]> {
  const { leave, rejoin } = group[0];
  const places = group.map(({ poi }) => poi.location);
  // Two thin matrices: one square one would time every place to every other.
  const out = await routing.matrix({ sources: [leave], targets: [...places, rejoin] }, { signal });
  const back = await routing.matrix({ sources: places, targets: [rejoin] }, { signal });
  const direct = out.durationsSeconds[0][places.length];
  return places.map((_, i) => {
    const there = out.durationsSeconds[0][i];
    const on = back.durationsSeconds[i][0];
    return there === null || on === null || direct === null
      ? null
      : Math.max(0, there + on - direct);
  });
}
