import { InjectionToken } from '@angular/core';

/**
 * Read from `config.json` at startup, so deployments change it without rebuilding.
 * After loading, URLs are absolute and service URLs have no trailing slash: append `/path`.
 */
export interface RuntimeConfig {
  /** MapLibre style JSON. The bundled default shows OpenStreetMap raster tiles: development only. */
  readonly mapStyleUrl: string;
  /** Valhalla base URL. */
  readonly routingUrl: string;
  /** Photon base URL. */
  readonly geocodingUrl: string;
  /** Overpass interpreter URL. */
  readonly poiUrl: string;
  /** Optional share server; empty disables it. */
  readonly shareServerUrl: string;
  /** Where "Sign out" leads, for a deployment behind forward auth; empty hides the link. */
  readonly signOutUrl: string;
  /** GeoJSON outline of the area routing covers, drawn on the planner's map; empty shows none. */
  readonly coverageUrl: string;
}

export const DEFAULT_RUNTIME_CONFIG: RuntimeConfig = {
  mapStyleUrl: 'map-style.json',
  routingUrl: 'http://localhost:8002',
  geocodingUrl: 'https://photon.komoot.io',
  poiUrl: 'https://overpass-api.de/api/interpreter',
  shareServerUrl: '',
  signOutUrl: '',
  coverageUrl: '',
};

/** Features that an empty value turns off. */
const OPTIONAL: readonly (keyof RuntimeConfig)[] = ['shareServerUrl', 'signOutUrl', 'coverageUrl'];

export const RUNTIME_CONFIG = new InjectionToken<RuntimeConfig>('RuntimeConfig', {
  providedIn: 'root',
  factory: () => DEFAULT_RUNTIME_CONFIG,
});

/** Keeps known keys holding an http(s) or relative URL; anything else falls back to the default. */
export function parseRuntimeConfig(value: unknown): RuntimeConfig {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const config: Record<keyof RuntimeConfig, string> = { ...DEFAULT_RUNTIME_CONFIG };
  for (const key of Object.keys(config) as (keyof RuntimeConfig)[]) {
    const candidate = input[key];
    if (candidate === undefined) {
      continue;
    }
    const disables = OPTIONAL.includes(key) && candidate === '';
    if (typeof candidate === 'string' && (disables || isUrl(candidate))) {
      config[key] = candidate;
    } else {
      console.warn(`config.json: ignoring invalid "${key}"`);
    }
  }
  return config;
}

function isUrl(value: string): boolean {
  try {
    return value !== '' && /^https?:$/.test(new URL(value, 'http://relative.invalid/').protocol);
  } catch {
    return false;
  }
}

export const CONFIG_TIMEOUT_MS = 5000;

export async function loadRuntimeConfig(
  baseUrl: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = CONFIG_TIMEOUT_MS,
): Promise<RuntimeConfig> {
  try {
    const response = await fetchFn(new URL('config.json', baseUrl), {
      cache: 'no-store',
      // A hung request must not leave a blank page.
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return resolveUrls(parseRuntimeConfig(await response.json()), baseUrl);
  } catch (error) {
    console.warn('config.json not loaded; using defaults', error);
    return resolveUrls(DEFAULT_RUNTIME_CONFIG, baseUrl);
  }
}

/** Makes relative URLs absolute. Empty (disabled) stays empty. */
function resolveUrls(config: RuntimeConfig, baseUrl: string): RuntimeConfig {
  const absolute = (url: string) => (url ? new URL(url, baseUrl).href : '');
  const service = (url: string) => absolute(url).replace(/\/+$/, '');
  return {
    mapStyleUrl: absolute(config.mapStyleUrl),
    routingUrl: service(config.routingUrl),
    geocodingUrl: service(config.geocodingUrl),
    poiUrl: service(config.poiUrl),
    shareServerUrl: service(config.shareServerUrl),
    signOutUrl: absolute(config.signOutUrl),
    coverageUrl: absolute(config.coverageUrl),
  };
}
