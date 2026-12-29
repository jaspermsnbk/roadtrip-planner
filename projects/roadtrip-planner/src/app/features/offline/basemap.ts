/** A tile source the deployment serves itself, which may therefore be kept on the device. */
export interface TileSource {
  readonly template: string;
  readonly minZoom: number;
  readonly maxZoom: number;
}

export interface Basemap {
  readonly sources: readonly TileSource[];
  /** Addresses of the sources' descriptions, which the map also needs without a network. */
  readonly descriptions: readonly string[];
}

/** The style files the service worker keeps; see `ngsw-config.json`. */
const KEPT_STYLES = ['map-style.json', 'deploy/map-style.json'];
const TIMEOUT_MS = 10_000;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const zoom = (value: unknown, otherwise: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 22
    ? value
    : otherwise;

/**
 * The parts of the map style that may be saved for offline use: tiles under the app's own `tiles/`,
 * where a deployment puts its PMTiles server. Tiles from anywhere else are never kept, since the
 * OpenStreetMap tile usage policy, for one, forbids it. Null when there are none. Rejects when the
 * style or a description cannot be read.
 */
export async function findBasemap(
  styleUrl: string,
  baseUrl: string,
  fetchFn: typeof fetch,
): Promise<Basemap | null> {
  // The style must also be there without a network.
  if (!KEPT_STYLES.some((file) => new URL(file, baseUrl).href === styleUrl)) return null;
  const own = new URL('tiles/', baseUrl).href;
  const read = async (url: string) => {
    const response = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return record(await response.json());
  };

  const sources: TileSource[] = [];
  const descriptions: string[] = [];
  for (const value of Object.values(record((await read(styleUrl))['sources']))) {
    const source = record(value);
    if (!['vector', 'raster', 'raster-dem'].includes(source['type'] as string)) continue;
    let description = source;
    if (typeof source['url'] === 'string') {
      const url = new URL(source['url'], styleUrl).href;
      if (!url.startsWith(own)) continue;
      description = await read(url);
      descriptions.push(url);
    }
    const tiles = description['tiles'];
    const template: unknown = Array.isArray(tiles) ? tiles[0] : undefined;
    if (typeof template !== 'string' || !template.startsWith(own)) continue;
    sources.push({
      template,
      minZoom: zoom(source['minzoom'] ?? description['minzoom'], 0),
      maxZoom: zoom(source['maxzoom'] ?? description['maxzoom'], 14),
    });
  }
  return sources.length ? { sources, descriptions } : null;
}
