import { describe, expect, it } from 'vitest';
import type { Position } from '../model/geo';
import { pathLengthMeters, pathProjector, pointAlong, simplifyPath, splitPath } from './corridor';

/** A degree of longitude on the equator. */
const DEGREE = 111_195;
const straight: Position[] = [
  [0, 0],
  [1, 0],
  [2, 0],
  [3, 0],
];

describe('corridor geometry', () => {
  it('drops points that do not change the shape, and keeps those that do', () => {
    expect(simplifyPath(straight, 100)).toEqual([
      [0, 0],
      [3, 0],
    ]);
    const bent: Position[] = [
      [0, 0],
      [1, 0.5],
      [2, 0],
    ];
    expect(simplifyPath(bent, 100)).toEqual(bent);
  });

  it('splits by length and by points, with each piece starting where the last ended', () => {
    const pieces = splitPath(
      [
        [0, 0],
        [3, 0],
      ],
      DEGREE,
    );
    expect(pieces).toHaveLength(3);
    expect(pieces[1][0]).toEqual(pieces[0].at(-1));
    expect(pieces.at(-1)!.at(-1)).toEqual([3, 0]);
    for (const piece of pieces) expect(pathLengthMeters(piece)).toBeLessThanOrEqual(DEGREE + 2);

    expect(splitPath(straight, Infinity, 2)).toEqual([
      [
        [0, 0],
        [1, 0],
      ],
      [
        [1, 0],
        [2, 0],
      ],
      [
        [2, 0],
        [3, 0],
      ],
    ]);
    expect(splitPath([[1, 1]], 10)).toEqual([[[1, 1]]]);
    expect(splitPath([], 10)).toEqual([]);
  });

  it('measures a point against the path and finds points along it', () => {
    const { offsetMeters, alongMeters } = pathProjector(straight)({ lng: 1.5, lat: 0.1 });
    expect(offsetMeters).toBeCloseTo(DEGREE / 10, -2);
    expect(alongMeters).toBeCloseTo(1.5 * DEGREE, -2);
    expect(pointAlong(straight, 2.5 * DEGREE).lng).toBeCloseTo(2.5);
    expect(pointAlong(straight, -5)).toEqual({ lng: 0, lat: 0 });
    expect(pointAlong(straight, 9 * DEGREE)).toEqual({ lng: 3, lat: 0 });
  });
});
