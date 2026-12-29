import type { RouteLeg } from '../model/route';
import { asObject, invalidResponse, requestJson, type HttpFetch } from './http';
import { ProviderError } from './provider-error';
import type {
  Departure,
  RequestOptions,
  TrafficEstimate,
  TrafficProvider,
  TrafficRequest,
} from './types';

export const TOMTOM_BASE_URL = 'https://api.tomtom.com';
/** Enough to hold TomTom to the planned road without sending a long route point for point. */
export const TOMTOM_MAX_POINTS = 2000;

export interface TomTomConfig {
  /** The user's own key. It goes to `baseUrl` only, in the query string, as the API requires. */
  readonly apiKey: string;
  readonly send: HttpFetch;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
}

/**
 * TomTom Routing API with `traffic=false`: its historic speeds for the departure time, without
 * current incidents. One request per leg, one after another, to stay within the free rate limit.
 */
export class TomTomTrafficProvider implements TrafficProvider {
  constructor(private readonly config: TomTomConfig) {}

  async adjust(
    { legs, departures }: TrafficRequest,
    options?: RequestOptions,
  ): Promise<TrafficEstimate> {
    // TomTom takes a date and time or "now", and "now" would be live traffic.
    if (departures.some(({ date }) => !date)) {
      throw new ProviderError('bad-request', 'A departure date is needed');
    }
    const legDurationsSeconds: number[] = [];
    for (const [i, leg] of legs.entries()) {
      legDurationsSeconds.push(await this.duration(leg, departures[i], options));
    }
    return { legDurationsSeconds, estimated: true, source: 'TomTom typical traffic' };
  }

  private async duration(
    { geometry }: RouteLeg,
    { date, time }: Departure,
    options?: RequestOptions,
  ): Promise<number> {
    const points = sample(geometry, TOMTOM_MAX_POINTS).map(([longitude, latitude]) => ({
      latitude,
      longitude,
    }));
    const end = ({ latitude, longitude }: (typeof points)[number]) => `${latitude},${longitude}`;
    const query = new URLSearchParams({
      key: this.config.apiKey,
      departAt: `${date}T${time}:00`,
      traffic: 'false',
      computeTravelTimeFor: 'all',
      travelMode: 'car',
      routeRepresentation: 'summaryOnly',
      reconstructionMode: 'track',
    });
    const body = await requestJson(
      { timeoutMs: 10_000, ...this.config, baseUrl: this.config.baseUrl ?? TOMTOM_BASE_URL },
      `/routing/1/calculateRoute/${end(points[0])}:${end(points[points.length - 1])}/json?${query}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ supportingPoints: points }),
      },
      options,
    );
    const routes = asObject(body)['routes'];
    const summary = asObject(asObject(Array.isArray(routes) ? routes[0] : undefined)['summary']);
    const seconds = summary['historicTrafficTravelTimeInSeconds'];
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
      throw invalidResponse('no historic travel time');
    }
    return seconds;
  }
}

/** At most `max` of the items, evenly spread, keeping the first and last. */
function sample<T>(items: readonly T[], max: number): readonly T[] {
  if (items.length <= max) return items;
  const step = (items.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => items[Math.round(i * step)]);
}
