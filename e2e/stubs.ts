import type { Page } from '@playwright/test';

export const PLACES: Record<string, [number, number]> = {
  Denver: [-104.99, 39.739],
  Moab: [-109.55, 38.573],
  'Las Vegas': [-115.139, 36.17],
};

const feature = (name: string, coordinates: [number, number]) => ({
  geometry: { coordinates },
  properties: { name },
});

/** Encodes a Valhalla polyline (six decimals). */
function encode(points: readonly { lat: number; lon: number }[]): string {
  let last = [0, 0];
  let out = '';
  for (const { lat, lon } of points) {
    const next = [Math.round(lat * 1e6), Math.round(lon * 1e6)];
    next.forEach((value, i) => {
      const delta = value - last[i];
      let chunk = delta < 0 ? ~(delta << 1) : delta << 1;
      for (; chunk >= 0x20; chunk >>= 5) out += String.fromCharCode((0x20 | (chunk & 0x1f)) + 63);
      out += String.fromCharCode(chunk + 63);
    });
    last = next;
  }
  return out;
}

/** Stands in for Photon and Valhalla. Returns the locations of each route request. */
export async function stubServices(page: Page) {
  const routes: { lat: number; lon: number }[][] = [];
  await page.route('https://photon.komoot.io/**', (route) => {
    const url = new URL(route.request().url());
    const text = url.searchParams.get('q')?.toLowerCase();
    const features = text
      ? Object.entries(PLACES)
          .filter(([name]) => name.toLowerCase().includes(text))
          .map(([name, at]) => feature(name, at))
      : [feature('Clicked place', [Number(url.searchParams.get('lon')), 40])];
    return route.fulfill({ json: { features } });
  });
  await page.route('http://localhost:8002/route', (route) => {
    const { locations } = route.request().postDataJSON() as { locations: (typeof routes)[number] };
    routes.push(locations);
    const legs = locations.slice(1).map((to, i) => ({
      summary: { length: 160.9344, time: 3600, has_toll: false },
      shape: encode([locations[i], to]),
    }));
    return route.fulfill({ json: { trip: { legs } } });
  });
  return routes;
}
