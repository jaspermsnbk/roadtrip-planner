import { loadCoverage, parseCoverage } from './coverage';

const ring = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 0],
];
const collection = (...geometries: unknown[]) => ({
  type: 'FeatureCollection',
  features: geometries.map((geometry) => ({ type: 'Feature', properties: {}, geometry })),
});
const polygon = { type: 'Polygon', coordinates: [ring] };
const multiPolygon = { type: 'MultiPolygon', coordinates: [[ring], [ring]] };

describe('coverage', () => {
  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it('accepts polygons and multipolygons', () => {
    const value = collection(polygon, multiPolygon);
    expect(parseCoverage(value)).toBe(value);
  });

  it('rejects anything else, whole', () => {
    for (const value of [
      null,
      'text',
      {},
      collection(),
      polygon,
      collection(polygon, { type: 'Point', coordinates: [0, 0] }),
      collection(polygon, null),
      collection({ type: 'Polygon', coordinates: [] }),
      collection({ type: 'Polygon', coordinates: [ring.slice(0, 2)] }),
      collection({ type: 'MultiPolygon', coordinates: [[[...ring.slice(0, 3), ['0', 0]]]] }),
    ]) {
      expect(parseCoverage(value)).toBeNull();
    }
  });

  it('loads the file', async () => {
    const fetchFn = vi.fn(async () => Response.json(collection(polygon)));
    expect(await loadCoverage('https://host.example/c.geojson', fetchFn)).toEqual(
      collection(polygon),
    );
    expect(fetchFn).toHaveBeenCalledWith('https://host.example/c.geojson', {
      cache: 'no-cache',
      signal: expect.any(AbortSignal),
    });
  });

  it('gives nothing for a file that is missing, not JSON or not an outline', async () => {
    for (const fetchFn of [
      async () => new Response('', { status: 404 }),
      async () => new Response('<!doctype html>'),
      async () => Response.json({}),
      async () => Promise.reject(new TypeError('offline')),
    ]) {
      expect(await loadCoverage('c.geojson', fetchFn)).toBeNull();
    }
  });
});
