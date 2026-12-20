import type { LngLat } from '../model/geo';
import { asObject, invalidResponse, requestJson, type HttpProviderConfig } from './http';
import type { GeocodingProvider, GeocodingQuery, Place, RequestOptions } from './types';

const DEFAULT_LIMIT = 5;

/** Place search from a Photon server. */
export class PhotonGeocodingProvider implements GeocodingProvider {
  constructor(private readonly config: HttpProviderConfig) {}

  async search(
    { text, near, limit = DEFAULT_LIMIT }: GeocodingQuery,
    options?: RequestOptions,
  ): Promise<readonly Place[]> {
    const q = text.trim();
    if (!q) {
      return [];
    }
    const params = new URLSearchParams({ q, limit: String(limit) });
    if (near) {
      params.set('lat', String(near.lat));
      params.set('lon', String(near.lng));
    }
    return this.places(`/api?${params}`, options);
  }

  async reverse({ lat, lng }: LngLat, options?: RequestOptions): Promise<Place | null> {
    const params = new URLSearchParams({ lat: String(lat), lon: String(lng), limit: '1' });
    const [place] = await this.places(`/reverse?${params}`, options);
    return place ?? null;
  }

  private async places(path: string, options?: RequestOptions): Promise<Place[]> {
    const { features } = asObject(await requestJson(this.config, path, {}, options));
    if (!Array.isArray(features)) {
      throw invalidResponse('no features');
    }
    return features.flatMap(toPlace);
  }
}

/** Skips a feature with no point or nothing to call it by. */
function toPlace(feature: unknown): Place[] {
  const { geometry, properties } = asObject(feature);
  const coordinates = asObject(geometry)['coordinates'];
  const [lng, lat] = Array.isArray(coordinates) ? (coordinates as unknown[]) : [];
  if (typeof lng !== 'number' || typeof lat !== 'number') {
    return [];
  }
  const tags = asObject(properties);
  const text = (key: string) => (typeof tags[key] === 'string' ? tags[key] : '');
  const street = [text('housenumber'), text('street')].filter(Boolean).join(' ');
  const parts = [
    text('name'),
    text('street') && street,
    text('city') || text('district'),
    text('county'),
    text('state'),
    text('country'),
  ].filter(Boolean);
  const label = [...new Set(parts)].join(', ');
  return label ? [{ name: parts[0], label, location: { lng, lat } }] : [];
}
