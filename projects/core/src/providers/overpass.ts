import type { Position } from '../model/geo';
import { isWebUrl } from '../model/links';
import { simplifyPath, splitPath } from './corridor';
import { asObject, invalidResponse, requestJson, type HttpProviderConfig } from './http';
import { ProviderError } from './provider-error';
import {
  POI_CATEGORIES,
  type Poi,
  type PoiCategory,
  type PoiProvider,
  type PoiQuery,
  type RequestOptions,
} from './types';

/** One request covers at most this much of the path, so long routes take several small ones. */
export const OVERPASS_CHUNK_METERS = 150_000;
const CHUNK_POINTS = 150;
/** Most results per category in one request. */
const PER_CATEGORY = 200;
const MAX_NAME = 200;
const MAX_URL = 2000;

interface Selector {
  readonly key: string;
  readonly values: readonly string[];
}

interface Rule {
  /** Used when a place has no name. Absent: unnamed places are not useful, so are left out. */
  readonly fallback?: string;
  readonly any: readonly Selector[];
}

const is = (key: string, ...values: string[]): Selector => ({ key, values });

/** The OpenStreetMap tags behind each category. */
const RULES: Record<PoiCategory, Rule> = {
  park: { any: [is('boundary', 'national_park'), is('leisure', 'nature_reserve', 'park')] },
  viewpoint: { fallback: 'Viewpoint', any: [is('tourism', 'viewpoint')] },
  museum: { any: [is('tourism', 'museum')] },
  roadside: { any: [is('tourism', 'attraction', 'artwork')] },
  fuel: { fallback: 'Gas station', any: [is('amenity', 'fuel')] },
  food: { fallback: 'Food', any: [is('amenity', 'restaurant', 'fast_food', 'cafe')] },
  'rest-area': { fallback: 'Rest area', any: [is('highway', 'rest_area', 'services')] },
  restroom: { fallback: 'Restroom', any: [is('amenity', 'toilets')] },
};

/** Points of interest from an Overpass API server, searched in a corridor around the path. */
export class OverpassPoiProvider implements PoiProvider {
  constructor(private readonly config: HttpProviderConfig) {}

  async search(
    { path, bufferMeters, categories, limit }: PoiQuery,
    options?: RequestOptions,
  ): Promise<readonly Poi[]> {
    const wanted = POI_CATEGORIES.filter((category) => categories.includes(category));
    if (!path.length || !wanted.length) {
      return [];
    }
    const radius = Math.max(1, Math.round(bufferMeters));
    const simple = simplifyPath(path, Math.min(radius / 4, 500));
    const found = new Map<string, Poi>();
    // One at a time: public servers allow very few concurrent queries.
    for (const piece of splitPath(simple, OVERPASS_CHUNK_METERS, CHUNK_POINTS)) {
      for (const poi of await this.query(piece, radius, wanted, options)) {
        found.set(poi.id, poi);
      }
    }
    return [...found.values()].slice(0, limit);
  }

  private async query(
    piece: readonly Position[],
    radius: number,
    categories: readonly PoiCategory[],
    options?: RequestOptions,
  ): Promise<Poi[]> {
    const body = asObject(
      await requestJson(
        this.config,
        '',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: new URLSearchParams({ data: overpassQuery(piece, radius, categories) }).toString(),
        },
        options,
      ),
    );
    const { elements, remark } = body;
    // A query that runs out of time or memory still answers 200, with what it had.
    if (typeof remark === 'string' && remark.includes('runtime error')) {
      throw new ProviderError('timeout', `Overpass: ${remark}`);
    }
    if (!Array.isArray(elements)) {
      throw invalidResponse('no elements');
    }
    return elements.flatMap((element) => toPoi(element, categories));
  }
}

export function overpassQuery(
  path: readonly Position[],
  radiusMeters: number,
  categories: readonly PoiCategory[],
): string {
  const line = path.map(([lng, lat]) => `${lat.toFixed(5)},${lng.toFixed(5)}`).join(',');
  const around = `(around:${radiusMeters},${line})`;
  const blocks = categories.map((category, i) => {
    const { any, fallback } = RULES[category];
    const named = fallback ? '' : '["name"]';
    const statements = any.map(
      ({ key, values }) => `nwr["${key}"~"^(${values.join('|')})$"]${named}${around};`,
    );
    // An `out` per category, so that a common one cannot crowd out the others.
    return `(${statements.join('')})->.c${i};.c${i} out center tags ${PER_CATEGORY};`;
  });
  return `[out:json][timeout:25];${blocks.join('')}`;
}

/** Tag values are written by anyone: drop control and text-direction characters, bound length. */
function clean(value: unknown): string {
  return typeof value === 'string'
    ? value
        .replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_NAME)
    : '';
}

function website(tags: Record<string, unknown>): string | undefined {
  for (const key of ['website', 'contact:website', 'url']) {
    const value = tags[key];
    if (typeof value !== 'string' || !isWebUrl(value.trim())) continue;
    const { href, username, password } = new URL(value.trim());
    // `user@host` addresses are a way to disguise where a link goes.
    if (!username && !password && href.length <= MAX_URL) return href;
  }
  return undefined;
}

function toPoi(element: unknown, categories: readonly PoiCategory[]): Poi[] {
  const { type, id, lat, lon, center, tags: raw } = asObject(element);
  const tags = asObject(raw);
  const point = asObject(center);
  const latitude = lat ?? point['lat'];
  const longitude = lon ?? point['lon'];
  if (
    (type !== 'node' && type !== 'way' && type !== 'relation') ||
    typeof id !== 'number' ||
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) ||
    tags['access'] === 'private' ||
    tags['access'] === 'no'
  ) {
    return [];
  }
  const category = categories.find((candidate) =>
    RULES[candidate].any.some(({ key, values }) => values.includes(tags[key] as string)),
  );
  if (!category) {
    return [];
  }
  const name =
    clean(tags['name:en']) ||
    clean(tags['name']) ||
    (RULES[category].fallback && (clean(tags['brand']) || clean(tags['operator']))) ||
    RULES[category].fallback;
  if (!name) {
    return [];
  }
  const url = website(tags);
  return [
    {
      id: `${type}/${id}`,
      name,
      category,
      location: { lng: longitude, lat: latitude },
      ...(url ? { website: url } : {}),
    },
  ];
}
