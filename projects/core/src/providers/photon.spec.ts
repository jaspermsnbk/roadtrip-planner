import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HttpFetch } from './http';
import { PhotonGeocodingProvider } from './photon';

/** Recorded from photon.komoot.io. */
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8'));

const answering = (body: unknown) => vi.fn<HttpFetch>(async () => Response.json(body));
const provider = (send: HttpFetch) =>
  new PhotonGeocodingProvider({ baseUrl: 'https://geo.test', send });

describe('PhotonGeocodingProvider', () => {
  it('searches near a point and maps recorded results', async () => {
    const send = answering(fixture('photon-search'));
    const places = await provider(send).search({
      text: ' moab & co ',
      near: { lng: -104.99, lat: 39.74 },
      limit: 2,
    });
    expect(send.mock.calls[0][0]).toBe(
      'https://geo.test/api?q=moab+%26+co&limit=2&lat=39.74&lon=-104.99',
    );
    expect(places).toHaveLength(2);
    expect(places[0]).toEqual({
      name: 'Moab',
      label: 'Moab, Grand, Utah, United States',
      location: { lng: -109.546214, lat: 38.5738096 },
    });
  });

  it('does not search for blank text', async () => {
    const send = answering({});
    await expect(provider(send).search({ text: '  ' })).resolves.toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('reverse geocodes a recorded result', async () => {
    const send = answering(fixture('photon-reverse'));
    const place = await provider(send).reverse({ lng: -122.3937, lat: 37.7955 });
    expect(send.mock.calls[0][0]).toBe(
      'https://geo.test/reverse?lat=37.7955&lon=-122.3937&limit=1',
    );
    expect(place).toMatchObject({
      name: 'Ferry Building Bike Rentals',
      label: expect.stringContaining('San Francisco, CA, United States'),
    });
  });

  it('names a nameless address by its street and skips empty features', async () => {
    const geometry = { type: 'Point', coordinates: [1, 2] };
    const send = answering({
      features: [
        { geometry, properties: { housenumber: '12', street: 'Main St', city: 'Moab' } },
        { geometry, properties: {} },
        { properties: { name: 'No geometry' } },
      ],
    });
    await expect(provider(send).search({ text: 'main' })).resolves.toEqual([
      { name: '12 Main St', label: '12 Main St, Moab', location: { lng: 1, lat: 2 } },
    ]);
  });

  it('returns null when nothing is there', async () => {
    const send = answering({ features: [] });
    await expect(provider(send).reverse({ lng: 0, lat: 0 })).resolves.toBeNull();
  });

  it('rejects a response without features', async () => {
    await expect(provider(answering({})).search({ text: 'x' })).rejects.toMatchObject({
      code: 'invalid-response',
    });
  });
});
