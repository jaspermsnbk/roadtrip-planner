import type { HttpFetch } from '@roadtrip/core';
import { delay } from './delay';

const RETRIES = 2;
/** A longer wait is reported to the user instead. */
const MAX_WAIT_SECONDS = 5;

/**
 * Public servers allow about one request a second, and a long route takes several. Waits and
 * resends a request answered with 429. Done per request, so a split route keeps its finished parts.
 */
export function retryRateLimited(send: HttpFetch): HttpFetch {
  return async (url, init) => {
    for (let attempt = 0; ; attempt++) {
      const response = await send(url, init);
      if (response.status !== 429 || attempt === RETRIES) return response;
      // Absent (or hidden by CORS) means a second; an HTTP date is not worth parsing here.
      const seconds = Number(response.headers.get('Retry-After') ?? 1);
      if (!(seconds <= MAX_WAIT_SECONDS)) return response;
      await delay(Math.max(seconds, 1) * 1000, init.signal);
    }
  };
}
