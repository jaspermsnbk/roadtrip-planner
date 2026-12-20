import type { Position } from '../model/geo';
import { isWebUrl } from '../model/links';
import { simplifyPath, splitPath } from './corridor';
import { asObject, invalidResponse, requestJson, type HttpProviderConfig } from './http';
import { ProviderError } from './provider-error';
import {
  CHARGER_TYPES,
  POI_CATEGORIES,
  type ChargerType,
  type Poi,
  type PoiCategory,
  type PoiProvider,
  type PoiQuery,
  type PoiResult,
  type RequestOptions,
} from './types';

/** One request covers at most this much of the path, so long routes take several small ones. */
export const OVERPASS_CHUNK_METERS = 150_000;
const CHUNK_POINTS = 150;
/** Most results per set of tags in one request. */
export const OVERPASS_SET_LIMIT = 200;
/** After this many failures in a row, the rest of the path is not tried. */
const GIVE_UP_AFTER = 2;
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
  /** Few and important: queried apart, so that the common ones cannot crowd them out. */
  readonly apart?: Selector;
}

const is = (key: string, ...values: string[]): Selector => ({ key, values });

/** The OpenStreetMap tags behind each category. */
const RULES: Record<PoiCategory, Rule> = {
  park: {
    any: [is('leisure', 'nature_reserve', 'park')],
    apart: is('boundary', 'national_park'),
  },
  viewpoint: { fallback: 'Viewpoint', any: [is('tourism', 'viewpoint')] },
  museum: { any: [is('tourism', 'museum')] },
  roadside: { any: [is('tourism', 'attraction', 'artwork')] },
  fuel: { fallback: 'Gas station', any: [is('amenity', 'fuel')] },
  food: { fallback: 'Food', any: [is('amenity', 'restaurant', 'fast_food', 'cafe')] },
  'rest-area': { fallback: 'Rest area', any: [is('highway', 'rest_area', 'services')] },
  restroom: { fallback: 'Restroom', any: [is('amenity', 'toilets')] },
  charging: { fallback: 'EV charger', any: [is('amenity', 'charging_station')] },
};

/** Points of interest from an Overpass API server, searched in a corridor around the path. */
export class OverpassPoiProvider implements PoiProvider {
  constructor(private readonly config: HttpProviderConfig) {}

  async search(
    { path, bufferMeters, categories, limit }: PoiQuery,
    options?: RequestOptions,
  ): Promise<PoiResult> {
    const wanted = POI_CATEGORIES.filter((category) => categories.includes(category));
    if (!path.length || !wanted.length) {
      return { pois: [], truncated: [], incomplete: false };
    }
    const radius = Math.max(1, Math.round(bufferMeters));
    const simple = simplifyPath(path, Math.min(radius / 4, 500));
    const found = new Map<string, Poi>();
    const truncated = new Set<PoiCategory>();
    let searched = 0;
    let failures = 0;
    let failure: unknown;
    // One at a time: public servers allow very few concurrent queries.
    for (const piece of splitPath(simple, OVERPASS_CHUNK_METERS, CHUNK_POINTS)) {
      try {
        const answer = await this.query(piece, radius, wanted, options);
        for (const poi of answer.pois) found.set(poi.id, poi);
        for (const category of answer.truncated) truncated.add(category);
        searched++;
        failures = 0;
      } catch (error) {
        if (error instanceof ProviderError && error.code === 'aborted') throw error;
        failure = error;
        if (++failures === GIVE_UP_AFTER) break;
      }
    }
    if (!searched) {
      throw failure;
    }
    return {
      pois: [...found.values()].slice(0, limit),
      truncated: wanted.filter((category) => truncated.has(category)),
      incomplete: failure !== undefined,
    };
  }

  private async query(
    piece: readonly Position[],
    radius: number,
    categories: readonly PoiCategory[],
    options?: RequestOptions,
  ): Promise<{ readonly pois: Poi[]; readonly truncated: PoiCategory[] }> {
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
    // One `count` element per set, in the order of the query's statements.
    const sets = querySets(categories);
    const counts = elements.map(asObject).filter(({ type }) => type === 'count');
    const truncated = counts.flatMap((count, i) =>
      Number(asObject(count['tags'])['total']) > OVERPASS_SET_LIMIT && sets[i]
        ? [sets[i].category]
        : [],
    );
    return { pois: elements.flatMap((element) => toPoi(element, categories)), truncated };
  }
}

/** The sets one query asks for, each with its own limit. */
function querySets(categories: readonly PoiCategory[]) {
  return categories.flatMap((category) => {
    const { any, apart, fallback } = RULES[category];
    return (apart ? [[apart], any] : [any]).map((selectors) => ({
      category,
      selectors,
      named: !fallback,
    }));
  });
}

export function overpassQuery(
  path: readonly Position[],
  radiusMeters: number,
  categories: readonly PoiCategory[],
): string {
  const line = path.map(([lng, lat]) => `${lat.toFixed(5)},${lng.toFixed(5)}`).join(',');
  const around = `(around:${radiusMeters},${line})`;
  const blocks = querySets(categories).map(({ selectors, named }, i) => {
    const statements = selectors.map(
      ({ key, values }) =>
        `nwr["${key}"~"^(${values.join('|')})$"]${named ? '["name"]' : ''}${around};`,
    );
    // The count tells whether the limit cut the set short. An `out` per set, so that a common
    // one cannot crowd out the others.
    return `(${statements.join('')})->.c${i};.c${i} out count;.c${i} out center tags ${OVERPASS_SET_LIMIT};`;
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

/** The OpenStreetMap `socket:*` keys behind each connector family. */
const SOCKETS: Record<ChargerType, readonly string[]> = {
  ccs: ['type1_combo', 'type2_combo'],
  nacs: ['nacs', 'tesla_supercharger', 'tesla_destination'],
  chademo: ['chademo'],
  j1772: ['type1', 'type1_cable'],
  type2: ['type2', 'type2_cable'],
};

/** What a charging station's tags say it offers. Much of this is missing in OpenStreetMap. */
function charging(tags: Record<string, unknown>): Pick<Poi, 'connectors' | 'maxKw'> {
  const listed = (socket: string) => {
    const value = tags[`socket:${socket}`];
    return typeof value === 'string' && !['', '0', 'no'].includes(value.trim());
  };
  const connectors = CHARGER_TYPES.filter((type) => SOCKETS[type].some(listed));
  const powers = Object.entries(tags).flatMap(([key, value]) =>
    /^(socket:\w+|charging_station):output$/.test(key) && typeof value === 'string'
      ? [...value.slice(0, MAX_NAME).matchAll(/(\d+(?:\.\d+)?)\s*kw/gi)].map(([, kw]) => Number(kw))
      : [],
  );
  const maxKw = Math.max(0, ...powers.filter((kw) => kw <= 1000));
  return { ...(connectors.length ? { connectors } : {}), ...(maxKw ? { maxKw } : {}) };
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
    querySets([candidate]).some(({ selectors }) =>
      selectors.some(({ key, values }) => values.includes(tags[key] as string)),
    ),
  );
  const charger = category === 'charging' ? charging(tags) : {};
  // Chargers for bicycles only are no use on a road trip.
  const bicycleOnly =
    category === 'charging' &&
    (tags['motorcar'] === 'no' ||
      (tags['bicycle'] === 'yes' && tags['motorcar'] !== 'yes' && !charger.connectors));
  if (!category || bicycleOnly) {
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
      ...charger,
    },
  ];
}
