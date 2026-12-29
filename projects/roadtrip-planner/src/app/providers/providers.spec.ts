import { TestBed } from '@angular/core/testing';
import { DEFAULT_RUNTIME_CONFIG, RUNTIME_CONFIG } from '../config/runtime-config';
import { GEOCODING_PROVIDER, provideGeocoding } from './geocoding.provider';
import { provideRouting, ROUTING_PROVIDER } from './routing.provider';

describe('providers', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('send routing and geocoding requests to the configured services', async () => {
    const fetchFn = vi.fn(async (_url: string) => Response.json({}, { status: 503 }));
    vi.stubGlobal('fetch', fetchFn);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: RUNTIME_CONFIG,
          useValue: {
            ...DEFAULT_RUNTIME_CONFIG,
            routingUrl: 'https://router.test',
            geocodingUrl: 'https://geo.test',
          },
        },
        provideRouting(),
        provideGeocoding(),
      ],
    });
    const here = { lng: 0, lat: 0 };

    await expect(
      TestBed.inject(ROUTING_PROVIDER).route({ waypoints: [here, here] }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await expect(TestBed.inject(GEOCODING_PROVIDER).reverse(here)).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual([
      'https://router.test/route',
      'https://geo.test/reverse?lat=0&lon=0&limit=1',
    ]);
  });
});
