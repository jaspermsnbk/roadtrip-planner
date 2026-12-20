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

  it('loads config.json relative to the base URL', async () => {
    const fetchFn = vi.fn(async () => new Response('{"routingUrl":"https://r.example"}'));
    const config = await loadRuntimeConfig('https://host.example/app/', fetchFn);
    expect(config.routingUrl).toBe('https://r.example');
    expect(fetchFn).toHaveBeenCalledWith(new URL('https://host.example/app/config.json'), {
      cache: 'no-store',
    });
  });

  it('falls back to defaults when the file is missing', async () => {
    const fetchFn = async () => new Response('', { status: 404 });
    expect(await loadRuntimeConfig('https://host.example/', fetchFn)).toEqual(
      DEFAULT_RUNTIME_CONFIG,
    );
  });
});
