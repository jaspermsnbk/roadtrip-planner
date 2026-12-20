import type { HttpFetch } from '@roadtrip/core';
import { retryRateLimited } from './retry-rate-limited';

const response = (status: number, retryAfter: string | null = null) => ({
  ok: status === 200,
  status,
  headers: { get: () => retryAfter },
  json: () => Promise.resolve({}),
});

describe('retryRateLimited', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resends after the wait the server asks for', async () => {
    const send = vi
      .fn<HttpFetch>()
      .mockResolvedValueOnce(response(429, '2'))
      .mockResolvedValue(response(200));
    const result = retryRateLimited(send)('u', {});
    await vi.advanceTimersByTimeAsync(1999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await result).status).toBe(200);
  });

  it('gives up after two retries, or at once when the wait is long', async () => {
    const send = vi.fn<HttpFetch>().mockResolvedValue(response(429));
    const result = retryRateLimited(send)('u', {});
    await vi.advanceTimersByTimeAsync(2000);
    expect((await result).status).toBe(429);
    expect(send).toHaveBeenCalledTimes(3);

    const slow = vi.fn<HttpFetch>().mockResolvedValue(response(429, '60'));
    expect((await retryRateLimited(slow)('u', {})).status).toBe(429);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('stops waiting when aborted', async () => {
    const send = vi.fn<HttpFetch>().mockResolvedValue(response(429));
    const controller = new AbortController();
    const result = retryRateLimited(send)('u', { signal: controller.signal });
    const rejected = expect(result).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await rejected;
    expect(send).toHaveBeenCalledTimes(1);
  });
});
