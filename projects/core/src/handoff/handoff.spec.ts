import {
  abetterRoutePlannerUrl,
  GOOGLE_MAPS_MOBILE_BROWSER_MAX_WAYPOINTS,
  navigationLinks,
  overnightDayEnds,
  type NavigationApp,
  type NavigationLink,
  type Waypoint,
} from './index';

interface Point extends Waypoint {
  readonly n: number;
}

const points = (count: number): Point[] =>
  Array.from({ length: count }, (_, n) => ({ n, location: { lat: 30 + n / 100, lng: -100 - n } }));

/** The stops the links visit, with each shared joint counted once. */
function visited(links: readonly NavigationLink<Point>[]): number[] {
  return links.flatMap((link, i) => {
    if (i) expect(link.points[0]).toBe(links[i - 1].points.at(-1));
    return link.points.slice(i ? 1 : 0).map((point) => point.n);
  });
}

const range = (count: number) => Array.from({ length: count }, (_, n) => n);
const at = (n: number) => `${(30 + n / 100).toFixed(6)},${(-100 - n).toFixed(6)}`;

describe('navigationLinks', () => {
  it('builds a Google Maps directions URL', () => {
    const [link] = navigationLinks('google', points(4));
    const url = new URL(link.url);

    expect(url.origin + url.pathname).toBe('https://www.google.com/maps/dir/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      api: '1',
      origin: at(0),
      destination: at(3),
      travelmode: 'driving',
      waypoints: `${at(1)}|${at(2)}`,
    });
    expect(link.url).toContain('%7C');
  });

  it('builds an Apple Maps directions URL with one waypoint parameter per stop', () => {
    const [link] = navigationLinks('apple', points(4));
    const url = new URL(link.url);

    expect(url.origin + url.pathname).toBe('https://maps.apple.com/directions');
    expect(url.searchParams.get('source')).toBe(at(0));
    expect(url.searchParams.get('destination')).toBe(at(3));
    expect(url.searchParams.getAll('waypoint')).toEqual([at(1), at(2)]);
    expect(url.searchParams.get('mode')).toBe('driving');
  });

  it('omits waypoints for two stops and links nothing for fewer', () => {
    expect(navigationLinks('google', points(2))[0].url).not.toContain('waypoints');
    expect(navigationLinks('google', points(1), { roundTrip: true })).toEqual([]);
    expect(navigationLinks('apple', [])).toEqual([]);
  });

  it.each<[NavigationApp, number]>([
    ['google', 9],
    ['google', GOOGLE_MAPS_MOBILE_BROWSER_MAX_WAYPOINTS],
    ['apple', 3],
    ['apple', 0],
  ])('never drops or exceeds the %s limit of %i waypoints', (app, maxWaypoints) => {
    for (const count of range(40).slice(2)) {
      const links = navigationLinks(app, points(count), { maxWaypoints });
      expect(visited(links)).toEqual(range(count));
      for (const link of links) {
        expect(link.points.length).toBeGreaterThanOrEqual(2);
        expect(link.points.length).toBeLessThanOrEqual(maxWaypoints + 2);
        expect(link.url.length).toBeLessThanOrEqual(2048);
      }
    }
  });

  it('uses each app limit by default', () => {
    expect(navigationLinks('google', points(11))).toHaveLength(1);
    expect(navigationLinks('google', points(12))).toHaveLength(2);
    expect(navigationLinks('apple', points(5))).toHaveLength(1);
    expect(navigationLinks('apple', points(6))).toHaveLength(2);
  });

  it('splits by day, then by the limit', () => {
    const links = navigationLinks('google', points(10), { dayEnds: [7, 2], maxWaypoints: 1 });

    expect(links.map(({ day, part, parts }) => [day, part, parts])).toEqual([
      [1, 1, 1],
      [2, 1, 3],
      [2, 2, 3],
      [2, 3, 3],
      [3, 1, 1],
    ]);
    expect(visited(links)).toEqual(range(10));
  });

  it('ignores day ends that split nothing', () => {
    const links = navigationLinks('google', points(4), { dayEnds: [0, 3, 9, -1, 1.5, 2, 2] });

    expect(links.map((link) => link.points.map((p) => p.n))).toEqual([
      [0, 1, 2],
      [2, 3],
    ]);
  });

  it('returns to the start on a round trip, where the last stop can end a day', () => {
    const links = navigationLinks('apple', points(3), { roundTrip: true, dayEnds: [2] });

    expect(links.map((link) => link.points.map((p) => p.n))).toEqual([
      [0, 1, 2],
      [2, 0],
    ]);
  });

  it('rejects a limit that could not advance', () => {
    expect(() => navigationLinks('google', points(3), { maxWaypoints: -1 })).toThrow(RangeError);
    expect(() => navigationLinks('google', points(3), { maxWaypoints: NaN })).toThrow(RangeError);
  });

  it('takes overnight stops as day ends', () => {
    expect(overnightDayEnds([{ overnight: false }, { overnight: true }])).toEqual([1]);
  });
});

describe('abetterRoutePlannerUrl', () => {
  const stops = [
    { name: 'A & B', location: { lat: 39.1234567, lng: -104.5 } },
    { name: 'Moab', location: { lat: 38.5, lng: -109.5 } },
  ];
  const destinations = (url: string | null) =>
    JSON.parse(new URL(url!).searchParams.get('destinations')!) as unknown[];

  it('lists the stops in order, and the start again for a loop', () => {
    const url = abetterRoutePlannerUrl(stops);
    expect(url).toMatch(/^https:\/\/abetterrouteplanner\.com\/\?destinations=/);
    expect(destinations(url)).toEqual([
      { address: 'A & B', lat: 39.123457, lon: -104.5 },
      { address: 'Moab', lat: 38.5, lon: -109.5 },
    ]);
    expect(destinations(abetterRoutePlannerUrl(stops, { roundTrip: true }))).toHaveLength(3);
  });

  it('needs two stops', () => {
    expect(abetterRoutePlannerUrl(stops.slice(1))).toBeNull();
  });
});
