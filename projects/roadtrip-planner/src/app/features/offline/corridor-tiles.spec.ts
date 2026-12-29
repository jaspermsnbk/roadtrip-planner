import type { Position } from '@roadtrip/core';
import { corridorTiles, type Tile } from './corridor-tiles';

const DENVER: Position = [-104.99, 39.739];
const MOAB: Position = [-109.55, 38.573];
const options = { minZoom: 0, maxZoom: 14, bufferMeters: 2000, maxTiles: 6000 };

/** The tile holding a position, by the usual Web Mercator formulas. */
function tileAt([lng, lat]: Position, z: number) {
  const radians = (lat * Math.PI) / 180;
  return {
    z,
    x: Math.floor(((lng + 180) / 360) * 2 ** z),
    y: Math.floor(((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2) * 2 ** z),
  };
}

const name = ({ z, x, y }: Tile) => `${z}/${x}/${y}`;

describe('corridorTiles', () => {
  it('covers the whole line at every level it takes, coarsest first', () => {
    const { tiles, maxZoom } = corridorTiles([DENVER, MOAB], options);
    expect(maxZoom).toBeGreaterThanOrEqual(12);
    // Looked up in a set: searching the list for each point is slow.
    const names = new Set(tiles.map(name));
    for (let z = 0; z <= maxZoom!; z++) {
      for (let t = 0; t <= 1; t += 0.001) {
        const on: Position = [
          DENVER[0] + (MOAB[0] - DENVER[0]) * t,
          DENVER[1] + (MOAB[1] - DENVER[1]) * t,
        ];
        expect(names).toContain(name(tileAt(on, z)));
      }
    }
    expect(tiles.map(({ z }) => z)).toEqual(tiles.map(({ z }) => z).sort((a, b) => a - b));
    expect(names.size).toBe(tiles.length);
  });

  it('includes the tiles the line only clips', () => {
    for (const [from, to] of [
      [DENVER, MOAB],
      [
        [-122, 37],
        [-118, 34],
      ],
    ] as [Position, Position][]) {
      // No buffer to speak of, so that only the traversal is at work.
      const { tiles, maxZoom } = corridorTiles([from, to], { ...options, bufferMeters: 1 });
      const names = new Set(tiles.map(name));
      const missed = new Set<string>();
      for (let z = 0; z <= maxZoom!; z++) {
        for (let i = 0; i <= 200_000; i++) {
          const t = i / 200_000;
          const on = name(
            tileAt([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t], z),
          );
          if (!names.has(on)) missed.add(on);
        }
      }
      expect(maxZoom).toBeGreaterThanOrEqual(12);
      expect([...missed]).toEqual([]);
    }
  }, 30_000);

  it('takes less detail for a long trip, never more tiles than allowed', () => {
    const long: Position[] = [
      [-122.4, 37.8],
      [-74, 40.7],
    ];
    const short = corridorTiles([DENVER, [-105, 39.75]], options);
    const far = corridorTiles(long, options);
    expect(short.maxZoom).toBe(14);
    expect(far.maxZoom).toBeLessThan(14);
    expect(far.tiles.length).toBeLessThanOrEqual(options.maxTiles);
  });

  it('takes the short way across the antimeridian', () => {
    const { tiles } = corridorTiles(
      [
        [179.9, -16.8],
        [-179.9, -16.8],
      ],
      { ...options, maxZoom: 10 },
    );
    const columns = tiles.filter(({ z }) => z === 10).map(({ x }) => x);
    expect(columns).toContain(0);
    expect(columns).toContain(1023);
    expect(columns).not.toContain(512);
  });

  it('takes nothing for no line, or when not even one level fits', () => {
    expect(corridorTiles([], options)).toEqual({ tiles: [], maxZoom: null });
    expect(corridorTiles([DENVER, MOAB], { ...options, maxTiles: 0 })).toEqual({
      tiles: [],
      maxZoom: null,
    });
  });
});
