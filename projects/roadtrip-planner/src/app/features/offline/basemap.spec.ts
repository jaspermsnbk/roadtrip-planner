import { findBasemap } from './basemap';

const BASE = 'https://trips.example/app/';
const STYLE = `${BASE}deploy/map-style.json`;
const TEMPLATE = `${BASE}tiles/basemap/{z}/{x}/{y}.mvt`;

const serve = (files: Record<string, unknown>) =>
  vi.fn(async (input: RequestInfo | URL) => {
    const body = files[String(input)];
    return body ? Response.json(body) : new Response(null, { status: 404 });
  });

const style = (source: unknown) => ({ version: 8, sources: { map: source } });

describe('findBasemap', () => {
  it("finds the deployment's own tiles, described or listed", async () => {
    const description = `${BASE}tiles/basemap.json`;
    const fetch = serve({
      [STYLE]: style({ type: 'vector', url: description }),
      [description]: { tiles: [TEMPLATE], minzoom: 0, maxzoom: 15 },
    });
    expect(await findBasemap(STYLE, BASE, fetch)).toEqual({
      sources: [{ template: TEMPLATE, minZoom: 0, maxZoom: 15 }],
      descriptions: [description],
    });
    const listed = serve({ [STYLE]: style({ type: 'vector', tiles: [TEMPLATE] }) });
    expect(await findBasemap(STYLE, BASE, listed)).toEqual({
      sources: [{ template: TEMPLATE, minZoom: 0, maxZoom: 14 }],
      descriptions: [],
    });
  });

  it('never takes tiles from anywhere else', async () => {
    for (const source of [
      { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'] },
      { type: 'vector', url: 'https://tiles.example/basemap.json' },
      { type: 'vector', tiles: ['https://trips.example/elsewhere/{z}/{x}/{y}.mvt'] },
      { type: 'vector', url: 'pmtiles://https://trips.example/app/tiles/basemap.pmtiles' },
    ]) {
      const fetch = serve({ [STYLE]: style(source) });
      expect(await findBasemap(STYLE, BASE, fetch)).toBeNull();
      // Nothing but the style was asked for.
      expect(fetch).toHaveBeenCalledTimes(1);
    }
    // Its own description pointing elsewhere is no better.
    const description = `${BASE}tiles/basemap.json`;
    const fetch = serve({
      [STYLE]: style({ type: 'vector', url: description }),
      [description]: { tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'] },
    });
    expect(await findBasemap(STYLE, BASE, fetch)).toBeNull();
  });

  it('refuses a style that would not be there without a network', async () => {
    const fetch = serve({});
    expect(await findBasemap('https://styles.example/map.json', BASE, fetch)).toBeNull();
    expect(await findBasemap(`${BASE}other-style.json`, BASE, fetch)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects when the style cannot be read', async () => {
    await expect(findBasemap(STYLE, BASE, serve({}))).rejects.toThrow();
  });
});
