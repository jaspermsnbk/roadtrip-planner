import { TestBed } from '@angular/core/testing';
import { decodeShareTrip, encodeShareTrip, serializeTripFile } from '@roadtrip/core';
import { DailyLegsPanel } from '../daily-legs/daily-legs-panel';
import { DENVER, MOAB, setUp } from '../route-builder/test-setup.spec-helper';

const KEY = 'secret-tomtom-key';

async function start(key?: string) {
  const { store } = await setUp();
  // Before anything reads it; `setUp` empties the storage.
  if (key) localStorage.setItem('roadtrip.tomtomKey', key);
  store.addStop(DENVER);
  store.addStop(MOAB);
  store.updateSettings({ maxDriveMinutesPerDay: 24 * 60, departureDate: '2030-05-07' });
  const fixture = TestBed.createComponent(DailyLegsPanel);
  const text = () => (fixture.nativeElement as HTMLElement).textContent!;
  return { store, fixture, text };
}

/** TomTom's answer, in the shape its documentation gives. */
const answer = () =>
  Response.json({ routes: [{ summary: { historicTrafficTravelTimeInSeconds: 36_000 } }] });

describe('typical traffic', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('shows the rule-of-thumb figure without a key, asking no one', async () => {
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);
    const { text } = await start();

    await vi.waitFor(() => expect(text()).toContain('(estimated, rule of thumb)'), {
      timeout: 3000,
    });
    expect(text()).toContain('not live');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("uses TomTom with the user's key, which stays out of trips, links and files", async () => {
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => answer());
    vi.stubGlobal('fetch', fetchFn);
    const { store, text } = await start(KEY);

    await vi.waitFor(() => expect(text()).toContain('10 h driving, arrive 7:00 PM'), {
      timeout: 3000,
    });
    expect(text()).toContain('(estimated, TomTom)');
    const [url, init] = fetchFn.mock.calls[0];
    expect(new URL(url).searchParams.get('key')).toBe(KEY);
    expect(init.cache).toBe('no-store');
    const trip = store.trip()!;
    const shared = await decodeShareTrip(await encodeShareTrip(trip));
    const file = serializeTripFile(trip, '2030-01-01T00:00:00Z');
    expect(JSON.stringify([trip, shared]) + file).not.toContain(KEY);
    expect(text()).not.toContain(KEY);
  });

  it('falls back to the rule of thumb and says why when TomTom fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );
    const { text } = await start(KEY);

    await vi.waitFor(() => expect(text()).toContain('TomTom could not be reached.'), {
      timeout: 3000,
    });
    expect(text()).toContain('(estimated, rule of thumb)');
  });
});
