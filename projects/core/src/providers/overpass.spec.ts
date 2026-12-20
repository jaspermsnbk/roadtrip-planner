import { describe, expect, it, vi } from 'vitest';
import type { HttpFetch } from './http';
import { OverpassPoiProvider, overpassQuery } from './overpass';
import type { PoiQuery } from './types';

const reply = (body: unknown, status = 200) => ({
  ok: status === 200,
  status,
  headers: { get: () => null },
  json: async () => body,
});

const node = (id: number, tags: Record<string, string>) => ({
  type: 'node',
  id,
  lat: 38.6,
  lon: -109.6,
  tags,
});

const query: PoiQuery = {
  path: [
    [-109.55, 38.57],
    [-109.6, 38.65],
  ],
  bufferMeters: 3000,
  categories: ['museum', 'fuel', 'viewpoint'],
};

function provider(body: unknown, status = 200) {
  const send = vi.fn<HttpFetch>(async () => reply(body, status));
  return { send, pois: new OverpassPoiProvider({ baseUrl: 'https://overpass.test/api', send }) };
}

const sent = (send: ReturnType<typeof provider>['send'], call = 0) =>
  new URLSearchParams(send.mock.calls[call][1].body).get('data')!;

describe('OverpassPoiProvider', () => {
  it('posts one corridor query with a limit per category', async () => {
    const { send, pois } = provider({ elements: [] });
    await pois.search(query);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe('https://overpass.test/api');
    const around = '(around:3000,38.57000,-109.55000,38.65000,-109.60000)';
    expect(sent(send)).toContain(`nwr["tourism"~"^(viewpoint)$"]${around};`);
    // A museum is no use without a name; a gas station is.
    expect(sent(send)).toContain(`nwr["tourism"~"^(museum)$"]["name"]${around};`);
    expect(sent(send)).toContain(`nwr["amenity"~"^(fuel)$"]${around};`);
    expect(sent(send).match(/out center tags 200;/g)).toHaveLength(3);
    // National parks have a set and a limit of their own, apart from city parks.
    const parks = overpassQuery(query.path, 5, ['park']);
    expect(parks).toMatch(/national_park[^;]*;\)->\.c0;\.c0 out count;\.c0 out center tags 200;/);
    expect(parks).toMatch(/nature_reserve\|park[^;]*;\)->\.c1;\.c1 out count;/);
  });

  it('parses nodes and areas, and leaves out what it cannot use', async () => {
    const { pois } = provider({
      elements: [
        node(1, { tourism: 'viewpoint' }),
        {
          type: 'way',
          id: 2,
          center: { lat: 38.7, lon: -109.7 },
          tags: { tourism: 'museum', name: 'Film Museum', website: 'https://museum.example/' },
        },
        node(3, { amenity: 'fuel', brand: 'Shell' }),
        node(4, { tourism: 'museum' }),
        node(5, { shop: 'bakery', name: 'Not asked for' }),
        node(6, { amenity: 'fuel', access: 'private' }),
        { type: 'node', id: 7, tags: { amenity: 'fuel' } },
        null,
      ],
    });
    expect((await pois.search(query)).pois).toEqual([
      {
        id: 'node/1',
        name: 'Viewpoint',
        category: 'viewpoint',
        location: { lng: -109.6, lat: 38.6 },
      },
      {
        id: 'way/2',
        name: 'Film Museum',
        category: 'museum',
        location: { lng: -109.7, lat: 38.7 },
        website: 'https://museum.example/',
      },
      { id: 'node/3', name: 'Shell', category: 'fuel', location: { lng: -109.6, lat: 38.6 } },
    ]);
  });

  it('does not trust tag values', async () => {
    const { pois } = provider({
      elements: [
        node(1, {
          tourism: 'viewpoint',
          name: ` Arch\u202e\n view ${'x'.repeat(500)}`,
          website: 'javascript:alert(1)',
          url: 'https://paypal.com@evil.example/',
        }),
      ],
    });
    const [poi] = (await pois.search(query)).pois;
    expect(poi.name).toMatch(/^Arch view x+$/);
    expect(poi.name).toHaveLength(200);
    expect(poi.website).toBeUndefined();
  });

  it('splits a long path into several requests and lists each place once', async () => {
    const { send, pois } = provider({ elements: [node(1, { amenity: 'fuel' })] });
    const found = await pois.search({
      ...query,
      path: [
        [-110, 38],
        [-105, 38],
      ],
    });
    // About 440 km in pieces of 150 km.
    expect(send).toHaveBeenCalledTimes(3);
    expect(sent(send, 2)).toContain('38.00000,-105.00000');
    expect(found.pois).toHaveLength(1);
    expect(found).toMatchObject({ truncated: [], incomplete: false });
  });

  it('asks nothing without a path or a category, and honours the limit', async () => {
    const { send, pois } = provider({
      elements: [node(1, { amenity: 'fuel' }), node(2, { amenity: 'fuel' })],
    });
    expect((await pois.search({ ...query, categories: [] })).pois).toEqual([]);
    expect((await pois.search({ ...query, path: [] })).pois).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect((await pois.search({ ...query, limit: 1 })).pois).toHaveLength(1);
  });

  it('names the categories whose results the limit cut short', async () => {
    const count = (total: number) => ({ type: 'count', id: 0, tags: { total: String(total) } });
    // Sets in query order: national parks, other parks, then fuel.
    const { pois } = provider({
      elements: [count(3), count(201), node(1, { leisure: 'park', name: 'P' }), count(200)],
    });
    const result = await pois.search({ ...query, categories: ['fuel', 'park'] });
    expect(result.truncated).toEqual(['park']);
    expect(result.pois).toHaveLength(1);
  });

  const longPath: PoiQuery = {
    ...query,
    path: [
      [-110, 38],
      [-105, 38],
    ],
  };

  it('keeps what it found when part of the path fails', async () => {
    const { send, pois } = provider({ elements: [node(1, { amenity: 'fuel' })] });
    send.mockResolvedValueOnce(reply({}, 504));
    const result = await pois.search(longPath);
    expect(send).toHaveBeenCalledTimes(3);
    expect(result.pois).toHaveLength(1);
    expect(result.incomplete).toBe(true);
  });

  it('gives up after two failures in a row, and rejects if nothing was searched', async () => {
    const { send, pois } = provider({}, 504);
    await expect(pois.search(longPath)).rejects.toMatchObject({ code: 'timeout' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('rejects partial answers, odd bodies and server errors', async () => {
    const remark = 'runtime error: Query timed out in "query" at line 1';
    await expect(provider({ elements: [], remark }).pois.search(query)).rejects.toMatchObject({
      code: 'timeout',
    });
    await expect(provider({}).pois.search(query)).rejects.toMatchObject({
      code: 'invalid-response',
    });
    await expect(provider({}, 429).pois.search(query)).rejects.toMatchObject({
      code: 'rate-limited',
    });
  });
});

describe('OverpassPoiProvider charging stations', () => {
  const charging = { ...query, categories: ['charging' as const] };
  const station = (id: number, tags: Record<string, string>) =>
    node(id, { amenity: 'charging_station', ...tags });

  it('reads the connectors and the highest power listed', async () => {
    const { send, pois } = provider({
      elements: [
        station(1, {
          operator: 'Volts',
          'socket:type1_combo': '4',
          'socket:tesla_supercharger': 'yes',
          'socket:chademo': 'no',
          'socket:type1': '0',
          'socket:type1_combo:output': '50 kW;150kW',
          'charging_station:output': '350 kW',
          'socket:type2:output': '22000 W',
        }),
        station(2, {}),
        station(3, { motorcar: 'no', bicycle: 'yes' }),
        station(4, { bicycle: 'yes', 'socket:schuko': '2' }),
      ],
    });
    const [full, bare, ...rest] = (await pois.search(charging)).pois;
    expect(full).toMatchObject({ name: 'Volts', connectors: ['ccs', 'nacs'], maxKw: 350 });
    expect(bare).toEqual({
      id: 'node/2',
      name: 'EV charger',
      category: 'charging',
      location: { lng: -109.6, lat: 38.6 },
    });
    expect(rest).toEqual([]);
    expect(sent(send)).toContain('nwr["amenity"~"^(charging_station)$"](around:');
  });
});
