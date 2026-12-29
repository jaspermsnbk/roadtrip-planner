export const COVERAGE_TIMEOUT_MS = 10_000;

/** The outlines of the areas routing covers, one feature per area. */
export type Coverage = GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon>;

const isPosition = (value: unknown): boolean =>
  Array.isArray(value) && value.length >= 2 && value.every((n) => Number.isFinite(n));

const isPolygon = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((ring) => Array.isArray(ring) && ring.length >= 4 && ring.every(isPosition));

function isArea(feature: unknown): boolean {
  const { type, geometry } = (feature ?? {}) as Partial<GeoJSON.Feature<GeoJSON.Geometry>>;
  if (type !== 'Feature') return false;
  if (geometry?.type === 'Polygon') return isPolygon(geometry.coordinates);
  return (
    geometry?.type === 'MultiPolygon' &&
    Array.isArray(geometry.coordinates) &&
    geometry.coordinates.length > 0 &&
    geometry.coordinates.every(isPolygon)
  );
}

/** A collection of polygons, or null: a partial outline would understate the area. */
export function parseCoverage(value: unknown): Coverage | null {
  const { type, features } = (value ?? {}) as Partial<Coverage>;
  const usable =
    type === 'FeatureCollection' &&
    Array.isArray(features) &&
    features.length > 0 &&
    features.every(isArea);
  return usable ? (value as Coverage) : null;
}

/** Null if the file is missing or unusable: the map then works as before. */
export async function loadCoverage(
  url: string,
  fetchFn: typeof fetch = fetch,
): Promise<Coverage | null> {
  try {
    const response = await fetchFn(url, {
      cache: 'no-cache',
      signal: AbortSignal.timeout(COVERAGE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const coverage = parseCoverage(await response.json());
    if (!coverage) throw new Error('not a collection of polygons');
    return coverage;
  } catch (error) {
    console.warn('Routing coverage not shown', error);
    return null;
  }
}
