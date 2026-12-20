import { requestJson, type HttpFetch } from './http';

const get = (send: HttpFetch, options?: { signal?: AbortSignal }, timeoutMs?: number) =>
  requestJson({ baseUrl: 'https://service.test', send, timeoutMs }, '/x', {}, options);

/** Never answers, but honors the signal like `fetch`. */
const hang: HttpFetch = (_url, { signal }) =>
  new Promise((_resolve, reject) =>
    signal!.addEventListener('abort', () => reject(new Error('AbortError'))),
  );

describe('requestJson', () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    [400, 'bad-request'],
    [404, 'unavailable'],
    [408, 'timeout'],
    [429, 'rate-limited'],
    [500, 'unavailable'],
    [504, 'timeout'],
  ])('maps HTTP %i to %s, even with a non-JSON body', async (status, code) => {
    await expect(get(async () => new Response('<html>', { status }))).rejects.toMatchObject({
      name: 'ProviderError',
      code,
    });
  });

  it('reads Retry-After as seconds or a date', async () => {
    const limited = (value: string) => async () =>
      new Response('', { status: 429, headers: { 'Retry-After': value } });
    await expect(get(limited('30'))).rejects.toMatchObject({ retryAfterSeconds: 30 });
    vi.useFakeTimers({ now: new Date('2030-01-01T00:00:00Z') });
    await expect(get(limited('Tue, 01 Jan 2030 00:01:00 GMT'))).rejects.toMatchObject({
      retryAfterSeconds: 60,
    });
  });

  it('reports a failed connection', async () => {
    await expect(get(() => Promise.reject(new TypeError('offline')))).rejects.toMatchObject({
      code: 'network',
    });
  });

  it('rejects a successful response that is not JSON', async () => {
    await expect(get(async () => new Response('<html>'))).rejects.toMatchObject({
      code: 'invalid-response',
    });
  });

  it('times out', async () => {
    vi.useFakeTimers();
    const result = expect(get(hang, undefined, 1000)).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(1000);
    await result;
  });

  it('cancels a request in flight', async () => {
    const controller = new AbortController();
    const result = expect(get(hang, { signal: controller.signal })).rejects.toMatchObject({
      code: 'aborted',
    });
    controller.abort();
    await result;
  });

  it('does not send once aborted', async () => {
    const send = vi.fn(hang);
    await expect(get(send, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(send).not.toHaveBeenCalled();
  });
});
