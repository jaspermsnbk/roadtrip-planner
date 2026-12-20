// Owned by T09. Hand-off links that open a planned route in Google Maps or Apple Maps.
import type { LngLat } from '../model/geo';

/** Anything with a position: a `Stop`, or a point such as a suggested overnight. */
export interface Waypoint {
  readonly location: LngLat;
}

export type NavigationApp = 'google' | 'apple';

/**
 * Intermediate waypoints allowed per Google Maps link, between origin and destination: "up to
 * three waypoints supported on mobile browsers, and a maximum of nine waypoints supported
 * otherwise". URLs are also limited to 2,048 characters, which nine coordinates are far below.
 * https://developers.google.com/maps/documentation/urls/get-started#directions-action
 * (checked 2026-12-19).
 */
export const GOOGLE_MAPS_MAX_WAYPOINTS = 9;
export const GOOGLE_MAPS_MOBILE_BROWSER_MAX_WAYPOINTS = 3;

/**
 * UNVERIFIED, deliberately low. Apple documents a repeatable `waypoint` parameter but states no
 * maximum (its examples use at most two).
 * https://developer.apple.com/documentation/mapkit/unified-map-urls (checked 2026-12-19; these
 * URLs need iOS 18.4, macOS 15.4 or later).
 */
export const APPLE_MAPS_MAX_WAYPOINTS = 3;

const DEFAULT_MAX_WAYPOINTS: Record<NavigationApp, number> = {
  google: GOOGLE_MAPS_MAX_WAYPOINTS,
  apple: APPLE_MAPS_MAX_WAYPOINTS,
};

export interface NavigationOptions {
  /** Adds the drive back to the first stop. */
  readonly roundTrip?: boolean;
  /**
   * Indexes of the stops where a day ends; the next day starts there. Without them the route is
   * one day. The ends of the route and indexes outside it are ignored.
   */
  readonly dayEnds?: readonly number[];
  /** Intermediate waypoints per link; a whole number, 0 or more. Defaults to the app's limit. */
  readonly maxWaypoints?: number;
}

export interface NavigationLink<T extends Waypoint> {
  readonly url: string;
  /** From 1. */
  readonly day: number;
  /** From 1, out of `parts`: a day with too many stops for one link takes several. */
  readonly part: number;
  readonly parts: number;
  /** Origin, waypoints and destination, in driving order. */
  readonly points: readonly T[];
}

/** The `dayEnds` for the stops where the traveler sleeps. */
export function overnightDayEnds(stops: readonly { readonly overnight: boolean }[]): number[] {
  return stops.flatMap((stop, index) => (stop.overnight ? [index] : []));
}

/**
 * Links that together cover the whole route in order. Each starts where the one before it ended,
 * so no stop is left out. Fewer than two stops give no links.
 */
export function navigationLinks<T extends Waypoint>(
  app: NavigationApp,
  stops: readonly T[],
  options: NavigationOptions = {},
): NavigationLink<T>[] {
  const { roundTrip = false, dayEnds = [], maxWaypoints = DEFAULT_MAX_WAYPOINTS[app] } = options;
  if (!Number.isInteger(maxWaypoints) || maxWaypoints < 0) {
    throw new RangeError('maxWaypoints must be a whole number, 0 or more');
  }
  if (stops.length < 2) return [];

  const path = roundTrip ? [...stops, stops[0]] : stops;
  const ends = [...new Set(dayEnds)]
    .filter((index) => Number.isInteger(index) && index > 0 && index < path.length - 1)
    .sort((a, b) => a - b);
  const bounds = [0, ...ends, path.length - 1];
  const build = app === 'google' ? googleMapsUrl : appleMapsUrl;

  return bounds.slice(1).flatMap((end, i) => {
    const drive = path.slice(bounds[i], end + 1);
    const step = maxWaypoints + 1;
    const parts = Math.ceil((drive.length - 1) / step);
    return Array.from({ length: parts }, (_, part) => {
      const points = drive.slice(part * step, part * step + step + 1);
      return { url: build(points), day: i + 1, part: part + 1, parts, points };
    });
  });
}

const coordinates = ({ location: { lat, lng } }: Waypoint) => `${lat.toFixed(6)},${lng.toFixed(6)}`;

function googleMapsUrl(points: readonly Waypoint[]): string {
  const params = new URLSearchParams({
    api: '1',
    origin: coordinates(points[0]),
    destination: coordinates(points[points.length - 1]),
    travelmode: 'driving',
  });
  const waypoints = points.slice(1, -1).map(coordinates);
  if (waypoints.length) params.set('waypoints', waypoints.join('|'));
  return `https://www.google.com/maps/dir/?${params}`;
}

function appleMapsUrl(points: readonly Waypoint[]): string {
  const params = new URLSearchParams({
    source: coordinates(points[0]),
    destination: coordinates(points[points.length - 1]),
    mode: 'driving',
  });
  for (const point of points.slice(1, -1)) params.append('waypoint', coordinates(point));
  return `https://maps.apple.com/directions?${params}`;
}

/**
 * Opens the trip's stops in A Better Route Planner, which does the full EV routing. Undocumented by
 * them: their web app reads a `destinations` JSON list (read from its code 2026-12-20). The car is
 * chosen there. Fewer than two stops give null.
 */
export function abetterRoutePlannerUrl(
  stops: readonly (Waypoint & { readonly name?: string })[],
  { roundTrip = false }: Pick<NavigationOptions, 'roundTrip'> = {},
): string | null {
  if (stops.length < 2) return null;
  const destinations = (roundTrip ? [...stops, stops[0]] : stops).map(
    ({ name, location: { lat, lng } }) => ({
      address: name ?? '',
      lat: Number(lat.toFixed(6)),
      lon: Number(lng.toFixed(6)),
    }),
  );
  const params = new URLSearchParams({ destinations: JSON.stringify(destinations) });
  return `https://abetterrouteplanner.com/?${params}`;
}
