/**
 * The provider proxy. Only the requests the planner itself makes are forwarded, rebuilt from checked
 * values: the upstream address is configuration, never anything the caller sends.
 */
import { OVERPASS_SET_LIMIT } from '@roadtrip/core';
import { ApiError } from './errors';
import type { UpstreamRequest } from './upstream';

/** Core splits longer routes and matrices into several requests within these. */
const MAX_ROUTE_LOCATIONS = 20;
const MAX_MATRIX_PAIRS = 2500;
const MAX_QUERY_TEXT = 200;
const MAX_OVERPASS_RADIUS = 50_000;
const MAX_OVERPASS_QUERY = 100_000;

const refuse = (what: string) =>
  new ApiError(400, 'not-allowed', `Not a supported request: ${what}.`);

function locations(value: unknown, max: number): { lat: number; lon: number }[] {
  if (!Array.isArray(value) || !value.length || value.length > max) {
    throw refuse('bad locations');
  }
  return value.map((item: unknown) => {
    const { lat, lon } = (item ?? {}) as Record<string, unknown>;
    if (typeof lat !== 'number' || typeof lon !== 'number') throw refuse('bad location');
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw refuse('bad location');
    return { lat, lon };
  });
}

/** `/route` and `/sources_to_targets` for cars. */
export function routingRequest(base: string, path: string, text: string): UpstreamRequest {
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw refuse('the body is not JSON');
  }
  if (input?.['costing'] !== 'auto' || input['units'] !== 'kilometers') {
    throw refuse('costing must be auto, in kilometers');
  }
  let body: object;
  if (path === '/route') {
    body = {
      locations: locations(input['locations'], MAX_ROUTE_LOCATIONS),
      directions_type: 'maneuvers',
    };
  } else {
    const sources = locations(input['sources'], MAX_MATRIX_PAIRS);
    const targets = locations(input['targets'], MAX_MATRIX_PAIRS);
    if (sources.length * targets.length > MAX_MATRIX_PAIRS) throw refuse('the matrix is too large');
    body = { sources, targets, verbose: true };
  }
  return {
    method: 'POST',
    url: base + path,
    contentType: 'text/plain;charset=UTF-8',
    body: JSON.stringify({ ...body, costing: 'auto', units: 'kilometers' }),
  };
}

const GEOCODING_PARAMS: Record<string, readonly string[]> = {
  '/api': ['q', 'limit', 'lat', 'lon'],
  '/reverse': ['lat', 'lon', 'limit'],
};

export function geocodingRequest(
  base: string,
  path: '/api' | '/reverse',
  query: URLSearchParams,
): UpstreamRequest {
  const forwarded = new URLSearchParams();
  for (const name of GEOCODING_PARAMS[path]) {
    const value = query.get(name);
    if (value === null) continue;
    if (name === 'q') {
      if (value.length > MAX_QUERY_TEXT) throw refuse('the search text is too long');
    } else {
      const number = Number(value);
      const max = name === 'limit' ? 50 : name === 'lat' ? 90 : 180;
      if (!value || !(Math.abs(number) <= max)) throw refuse(`bad ${name}`);
    }
    forwarded.set(name, value);
  }
  return { method: 'GET', url: `${base}${path}?${forwarded}` };
}

// The shape of the queries `overpassQuery` in core writes. Anything else is refused, so the proxy
// cannot be used to run arbitrary Overpass queries on the upstream.
const STATEMENT =
  String.raw`nwr\["(?:leisure|boundary|tourism|amenity|highway)"~"\^\([a-z_|]{1,100}\)\$"\]` +
  String.raw`(?:\["name"\])?\(around:(\d{1,6})(?:,-?\d{1,3}\.\d{5}){2,400}\);`;
const SET = new RegExp(
  String.raw`\(((?:${STATEMENT}){1,2})\)->\.(c\d{1,2});\.\3 out count;\.\3 out center tags ` +
    `${OVERPASS_SET_LIMIT};`,
  'y',
);
const HEADER = '[out:json][timeout:25];';
const MAX_SETS = 12;

function isPlannerQuery(query: string): boolean {
  if (query.length > MAX_OVERPASS_QUERY || !query.startsWith(HEADER)) return false;
  const radii = [...query.matchAll(/\(around:(\d+),/g)].map((match) => Number(match[1]));
  if (radii.some((radius) => radius > MAX_OVERPASS_RADIUS)) return false;
  SET.lastIndex = HEADER.length;
  for (let sets = 0; sets < MAX_SETS; sets++) {
    if (!SET.test(query)) return false;
    if (SET.lastIndex === query.length) return true;
  }
  return false;
}

export function poiRequest(url: string, form: string): UpstreamRequest {
  const data = new URLSearchParams(form).get('data') ?? '';
  if (!isPlannerQuery(data)) throw refuse('not a query the planner makes');
  return {
    method: 'POST',
    url,
    contentType: 'application/x-www-form-urlencoded;charset=UTF-8',
    body: new URLSearchParams({ data }).toString(),
  };
}
