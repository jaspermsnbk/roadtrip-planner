import { simplifyPath, type Position } from '@roadtrip/core';

export interface Tile {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

export interface CorridorOptions {
  readonly minZoom: number;
  readonly maxZoom: number;
  /** Kept this far from the line, each side. */
  readonly bufferMeters: number;
  readonly maxTiles: number;
}

/** Up to here the tiles beside the line are taken too: the whole trip is looked at on a wide view. */
const OVERVIEW_ZOOM = 8;
const EQUATOR_METERS = 40_075_017;
const MAX_LATITUDE = 85.0511;
/** Samples are at most this far apart, in tiles. */
const STEP = 0.25;

/** Where a position falls on the Web Mercator grid of a zoom level, in tiles. */
function project([lng, lat]: Position, size: number): [number, number] {
  const clamped = Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, lat));
  const sine = Math.sin((clamped * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI);
  return [((lng + 180) / 360) * size, y * size];
}

/** The tiles of one level near the path, or null once there are more than `limit`. */
function level(
  path: readonly Position[],
  z: number,
  bufferMeters: number,
  limit: number,
): Tile[] | null {
  const size = 2 ** z;
  const tiles = new Map<number, Tile>();
  const around = ([px, py]: [number, number], latitude: number) => {
    const tileMeters = (EQUATOR_METERS * Math.cos((latitude * Math.PI) / 180)) / size;
    // At least a step, so that no tile the line only clips falls between two samples.
    const radius = Math.max(bufferMeters / tileMeters, z <= OVERVIEW_ZOOM ? 1 : STEP);
    const bottom = Math.min(size - 1, Math.floor(py + radius));
    for (let y = Math.max(0, Math.floor(py - radius)); y <= bottom; y++) {
      for (let column = Math.floor(px - radius); column <= Math.floor(px + radius); column++) {
        const x = ((column % size) + size) % size;
        tiles.set(y * size + x, { z, x, y });
      }
    }
  };

  around(project(path[0], size), path[0][1]);
  for (let i = 1; i < path.length; i++) {
    const [lng, lat] = path[i - 1];
    // The short way round, across the antimeridian if need be.
    const east = ((((path[i][0] - lng + 180) % 360) + 360) % 360) - 180;
    const north = path[i][1] - lat;
    const [ax, ay] = project(path[i - 1], size);
    const [bx, by] = project([lng + east, path[i][1]], size);
    // Sampled along the line as drawn in degrees.
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / STEP));
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      around(project([lng + east * t, lat + north * t], size), lat + north * t);
      if (tiles.size > limit) return null;
    }
  }
  return tiles.size > limit ? null : [...tiles.values()];
}

/**
 * The map tiles along a path, coarsest first. Only whole zoom levels are taken, and no more than
 * `maxTiles` in all, so a long trip gets less detail rather than a map that stops halfway.
 */
export function corridorTiles(
  path: readonly Position[],
  { minZoom, maxZoom, bufferMeters, maxTiles }: CorridorOptions,
): { readonly tiles: Tile[]; readonly maxZoom: number | null } {
  const tiles: Tile[] = [];
  let reached: number | null = null;
  if (path.length) {
    const line = simplifyPath(path, 200);
    for (let z = minZoom; z <= maxZoom; z++) {
      const found = level(line, z, bufferMeters, maxTiles - tiles.length);
      if (!found) break;
      for (const tile of found) tiles.push(tile);
      reached = z;
    }
  }
  return { tiles, maxZoom: reached };
}
