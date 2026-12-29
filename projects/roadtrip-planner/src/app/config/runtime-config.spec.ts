import { DEFAULT_RUNTIME_CONFIG, loadRuntimeConfig, parseRuntimeConfig } from './runtime-config';

describe('runtime config', () => {
  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it('merges valid overrides over the defaults', () => {
    const config = parseRuntimeConfig({ routingUrl: '/valhalla', shareServerUrl: '', extra: 1 });
    expect(config).toEqual({ ...DEFAULT_RUNTIME_CONFIG, routingUrl: '/valhalla' });
  });

  it('ignores invalid values', () => {
    expect(
      parseRuntimeConfig({ routingUrl: 'javascript:alert(1)', mapStyleUrl: '', poiUrl: 5 }),
    ).toEqual(DEFAULT_RUNTIME_CONFIG);
    expect(parseRuntimeConfig(null)).toEqual(DEFAULT_RUNTIME_CONFIG);
  });

  it('loads config.json relative to the base URL, with a time limit', async () => {
    const fetchFn = vi.fn(async () => new Response('{"routingUrl":"https://r.example"}'));
    const config = await loadRuntimeConfig('https://host.example/app/', fetchFn);
    expect(config.routingUrl).toBe('https://r.example');
    expect(fetchFn).toHaveBeenCalledWith(new URL('https://host.example/app/config.json'), {
      cache: 'no-store',
      signal: expect.any(AbortSignal),
    });
  });

  it('resolves relative URLs and strips trailing slashes from service URLs', async () => {
    const fetchFn = async () =>
      Response.json({
        routingUrl: '/valhalla/',
        geocodingUrl: 'photon//',
        poiUrl: 'https://o.example/api/',
        mapStyleUrl: 'styles/a.json?key=1',
      });
    expect(await loadRuntimeConfig('https://host.example/app/', fetchFn)).toEqual({
      routingUrl: 'https://host.example/valhalla',
      geocodingUrl: 'https://host.example/app/photon',
      poiUrl: 'https://o.example/api',
      mapStyleUrl: 'https://host.example/app/styles/a.json?key=1',
      shareServerUrl: '',
      signOutUrl: '',
      coverageUrl: '',
    });
  });

  it('takes an optional coverage outline address', async () => {
    expect(parseRuntimeConfig({ coverageUrl: '' }).coverageUrl).toBe('');
    expect(parseRuntimeConfig({ coverageUrl: 'javascript:alert(1)' }).coverageUrl).toBe('');
    const fetchFn = async () => Response.json({ coverageUrl: 'coverage/coverage.geojson' });
    const config = await loadRuntimeConfig('https://host.example/app/', fetchFn);
    expect(config.coverageUrl).toBe('https://host.example/app/coverage/coverage.geojson');
  });

  it('takes a sign-out address that is safe to link to, or none', async () => {
    for (const signOutUrl of ['https://auth.example/logout', '/oauth2/sign_out', '']) {
      expect(parseRuntimeConfig({ signOutUrl }).signOutUrl).toBe(signOutUrl);
    }
    for (const signOutUrl of ['javascript:alert(1)', 'data:text/html,x', 7]) {
      expect(parseRuntimeConfig({ signOutUrl }).signOutUrl).toBe('');
    }
    const fetchFn = async () => Response.json({ signOutUrl: 'sign-out/' });
    const config = await loadRuntimeConfig('https://host.example/app/', fetchFn);
    expect(config.signOutUrl).toBe('https://host.example/app/sign-out/');
  });

  const defaults = {
    ...DEFAULT_RUNTIME_CONFIG,
    mapStyleUrl: 'https://host.example/map-style.json',
  };

  it('falls back to defaults when the file is missing', async () => {
    const fetchFn = async () => new Response('', { status: 404 });
    expect(await loadRuntimeConfig('https://host.example/', fetchFn)).toEqual(defaults);
  });

  it('falls back to defaults when the request hangs', async () => {
    const fetchFn: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) =>
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)),
      );
    expect(await loadRuntimeConfig('https://host.example/', fetchFn, 10)).toEqual(defaults);
  });
});
