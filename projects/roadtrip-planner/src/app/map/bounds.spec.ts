import { boundsOf, inView } from './bounds';

const at = (lng: number, lat = 0) => ({ lng, lat });

describe('boundsOf', () => {
  it('boxes points the ordinary way', () => {
    expect(boundsOf([at(-105, 40), at(-115, 36)])).toEqual([
      [-115, 36],
      [-105, 40],
    ]);
    expect(boundsOf([at(10, 5)])).toEqual([
      [10, 5],
      [10, 5],
    ]);
  });

  it('crosses the antimeridian when that is the short way', () => {
    expect(boundsOf([at(-175, -18), at(178, -17)])).toEqual([
      [178, -18],
      [185, -17],
    ]);
  });
});

describe('inView', () => {
  it('finds a point a whole turn away', () => {
    const view = { contains: ([lng]: [number, number]) => lng >= 170 && lng <= 190 };
    expect(inView(view, at(-175))).toBe(true);
    expect(inView(view, at(0))).toBe(false);
  });
});
