import { createStop, createTrip, type Trip } from '../model';
import { TripDataError } from '../trip-file';
import { MAX_SHARE_BYTES, MAX_SHARE_LENGTH, decodeShareTrip, encodeShareTrip } from './index';

const NOW = '2026-05-01T12:00:00.000Z';

const trip = createTrip({
  now: NOW,
  name: 'Utah – parks ⛰',
  stops: [
    createStop({
      name: 'Moab',
      location: { lng: -109.55, lat: 38.573 },
      overnight: true,
      note: 'Arches\nat dawn',
      links: [{ id: 'l1', url: 'https://example.com/a?b=1#c', title: 'Guide' }],
      costs: [{ id: 'c1', category: 'lodging', amount: 120.5 }],
    }),
  ],
});

/** Share text for any string, as a hostile sender could make it. */
async function pack(content: string): Promise<string> {
  const stream = new Blob([content]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return `1.${Buffer.from(bytes).toString('base64url')}`;
}

describe('share codec', () => {
  it('round-trips a trip as versioned, URL-safe text', async () => {
    const text = await encodeShareTrip(trip);
    expect(text).toMatch(/^1\.[\w-]+$/);
    expect(await decodeShareTrip(text)).toEqual(trip);
  });

  it('compresses', async () => {
    const stops = Array.from({ length: 100 }, (_, i) =>
      createStop({ name: `Stop ${i}`, location: { lng: i / 10, lat: 40 } }),
    );
    const long = createTrip({ now: NOW, stops });
    const text = await encodeShareTrip(long);
    expect(text.length).toBeLessThan(JSON.stringify(long).length / 2);
    expect((await decodeShareTrip(text)).stops).toHaveLength(100);
  });

  it('strips derived and unknown data', async () => {
    const extra = {
      ...trip,
      route: { legs: [1] },
      stops: [{ ...trip.stops[0], arrival: '10:00' }],
    } as unknown as Trip;
    expect(await decodeShareTrip(await encodeShareTrip(extra))).toEqual(trip);
  });

  it.each([
    ['', /damaged/],
    ['1.', /damaged/],
    ['1.!!!', /damaged/],
    ['1.AAAAA', /damaged/],
    ['9.AAAA', /not supported/],
  ])('rejects %j', async (text, message) => {
    await expect(decodeShareTrip(text)).rejects.toThrow(message);
  });

  it('rejects a truncated link', async () => {
    const text = await encodeShareTrip(trip);
    await expect(decodeShareTrip(text.slice(0, -10))).rejects.toThrow(TripDataError);
  });

  it('rejects content that is not a trip', async () => {
    await expect(decodeShareTrip(await pack('not json'))).rejects.toThrow(/damaged/);
    await expect(decodeShareTrip(await pack('{"a":1}'))).rejects.toThrow(/valid trip/);
  });

  it('rejects links that are not http or https', async () => {
    const stop = { ...trip.stops[0], links: [{ id: 'x', url: 'javascript:alert(1)' }] };
    const text = await pack(JSON.stringify({ ...trip, stops: [stop] }));
    await expect(decodeShareTrip(text)).rejects.toThrow(/http or https/);
  });

  it('stops decompressing past the size limit', async () => {
    const bomb = await pack(' '.repeat(MAX_SHARE_BYTES * 3));
    expect(bomb.length).toBeLessThan(100_000);
    await expect(decodeShareTrip(bomb)).rejects.toThrow(/too large/);
  });

  it('rejects overlong text before decoding it', async () => {
    await expect(decodeShareTrip('1.' + 'A'.repeat(MAX_SHARE_LENGTH))).rejects.toThrow(/too large/);
  });

  it('refuses to encode what it would not decode', async () => {
    await expect(encodeShareTrip({ ...trip, name: '' })).rejects.toThrow(TripDataError);
    const huge = createStop({ ...trip.stops[0], note: 'x'.repeat(20_000) });
    const stops = Array.from({ length: 501 }, (_, i) => ({ ...huge, id: `s${i}` }));
    await expect(encodeShareTrip({ ...trip, stops })).rejects.toThrow(/too large/);
  });
});
