import type { LngLat, Position } from '../model/geo';
import type { RouteLeg, RouteResult } from '../model/route';
import type { ProviderErrorCode } from './provider-error';

export interface RequestOptions {
  /** Aborting rejects with `ProviderError('aborted')`. */
  readonly signal?: AbortSignal;
}

export interface RouteRequest {
  /** At least two, in driving order. */
  readonly waypoints: readonly LngLat[];
  /** Adds a final leg back to the first waypoint. */
  readonly roundTrip?: boolean;
}

export interface MatrixRequest {
  readonly sources: readonly LngLat[];
  readonly targets: readonly LngLat[];
}

/** Indexed `[source][target]`; null where there is no route. */
export interface MatrixResult {
  readonly durationsSeconds: readonly (readonly (number | null)[])[];
  readonly distancesMeters: readonly (readonly (number | null)[])[];
}

export interface RoutingProvider {
  route(request: RouteRequest, options?: RequestOptions): Promise<RouteResult>;
  matrix(request: MatrixRequest, options?: RequestOptions): Promise<MatrixResult>;
}

export interface Place {
  readonly name: string;
  /** Longer description that tells same-named places apart. */
  readonly label: string;
  readonly location: LngLat;
}

export interface GeocodingQuery {
  readonly text: string;
  /** Rank results near this point higher. */
  readonly near?: LngLat;
  readonly limit?: number;
}

export interface GeocodingProvider {
  search(query: GeocodingQuery, options?: RequestOptions): Promise<readonly Place[]>;
  reverse(location: LngLat, options?: RequestOptions): Promise<Place | null>;
}

export const POI_CATEGORIES = [
  'park',
  'viewpoint',
  'museum',
  'roadside',
  'fuel',
  'food',
  'rest-area',
  'restroom',
  'charging',
] as const;
export type PoiCategory = (typeof POI_CATEGORIES)[number];

/** EV connector families. CCS covers both CCS1 and CCS2: a region only has one of them. */
export const CHARGER_TYPES = ['ccs', 'nacs', 'chademo', 'j1772', 'type2'] as const;
export type ChargerType = (typeof CHARGER_TYPES)[number];

export interface Poi {
  readonly id: string;
  readonly name: string;
  readonly category: PoiCategory;
  readonly location: LngLat;
  readonly website?: string;
  /** Charging stations only: the connector types listed. Absent when none are. */
  readonly connectors?: readonly ChargerType[];
  /** Charging stations only: the highest power listed, in kW. */
  readonly maxKw?: number;
}

export interface PoiQuery {
  /** Route geometry to search along. */
  readonly path: readonly Position[];
  readonly bufferMeters: number;
  readonly categories: readonly PoiCategory[];
  readonly limit?: number;
}

export interface PoiResult {
  readonly pois: readonly Poi[];
  /** Categories with more places than could be returned: their lists have gaps. */
  readonly truncated: readonly PoiCategory[];
  /** True when part of the path could not be searched. */
  readonly incomplete: boolean;
}

export interface PoiProvider {
  /** Rejects only when none of the path could be searched. */
  search(query: PoiQuery, options?: RequestOptions): Promise<PoiResult>;
}

/** Provenance that the UI must show for any priced or adjusted figure. */
export interface Sourced {
  /** True for regional averages and the like; label these "estimated". */
  readonly estimated: boolean;
  /** Where the number came from. */
  readonly source: string;
  /** `YYYY-MM-DD` the data was current, when known. */
  readonly asOf?: string;
}

export interface FuelPrice extends Sourced {
  readonly pricePerGallon: number;
  readonly currency: string;
}

export interface FuelPriceProvider {
  getPrice(location: LngLat, options?: RequestOptions): Promise<FuelPrice>;
}

export interface TollEstimate extends Sourced {
  readonly amount: number;
  readonly currency: string;
}

export interface TollProvider {
  /** Null when the cost of a tolled route cannot be estimated. Untolled routes are 0. */
  estimate(route: RouteResult, options?: RequestOptions): Promise<TollEstimate | null>;
}

/** Local date and time at the place the drive starts. */
export interface Departure {
  /** `YYYY-MM-DD`; null when the trip has no date. */
  readonly date: string | null;
  /** `HH:MM` 24-hour. */
  readonly time: string;
}

export interface TrafficRequest {
  /** The drives to adjust, each made without a long break. Their totals are not used. */
  readonly legs: readonly RouteLeg[];
  /** When each of `legs` sets off: one per leg. */
  readonly departures: readonly Departure[];
}

export interface TrafficEstimate extends Sourced {
  /** One entry per requested leg. */
  readonly legDurationsSeconds: readonly number[];
  /** Why this is a fallback figure; absent when the preferred source gave it, or there is none. */
  readonly fallback?: ProviderErrorCode;
}

/** Typical traffic only, never live. */
export interface TrafficProvider {
  adjust(request: TrafficRequest, options?: RequestOptions): Promise<TrafficEstimate>;
}
