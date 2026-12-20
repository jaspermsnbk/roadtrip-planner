/**
 * The only outgoing requests the server makes: to the configured providers, cached, a few at a time,
 * without following redirects (which could lead anywhere).
 */
import type { HttpFetch } from '@roadtrip/core';
import { ApiError } from './errors';

export type ServiceName = 'routing' | 'geocoding' | 'poi';

export interface UpstreamRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly contentType?: string;
  readonly body?: string;
}

export interface UpstreamResponse {
  readonly status: number;
  readonly body: string;
  readonly retryAfter: string | null;
}

const LIMITS: Record<ServiceName, { concurrency: number; timeoutMs: number; ttlMs: number }> = {
  routing: { concurrency: 4, timeoutMs: 20_000, ttlMs: 60 * 60_000 },
  geocoding: { concurrency: 4, timeoutMs: 20_000, ttlMs: 60 * 60_000 },
  // Public Overpass servers allow very few at once, and their queries are slow.
  poi: { concurrency: 2, timeoutMs: 40_000, ttlMs: 60 * 60_000 },
};
const MAX_WAITING = 32;
const MAX_RESPONSE_BYTES = 30_000_000;
const MAX_CACHE_BYTES = 100_000_000;

type Send = typeof fetch;

export class Upstream {
  /** Oldest use first. */
  private readonly cache = new Map<string, { response: UpstreamResponse; expires: number }>();
  private cacheBytes = 0;
  private readonly gates = new Map<ServiceName, Gate>();

  constructor(
    private readonly userAgent: string,
    private readonly send: Send = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** `signal` is the caller giving up: it leaves the queue, or cuts its request short. */
  async request(
    service: ServiceName,
    request: UpstreamRequest,
    signal?: AbortSignal,
  ): Promise<UpstreamResponse> {
    const key = JSON.stringify([request.method, request.url, request.body ?? '']);
    const cached = this.cached(key);
    if (cached) return cached;
    let gate = this.gates.get(service);
    if (!gate) this.gates.set(service, (gate = new Gate(LIMITS[service].concurrency)));
    return gate.run(async () => {
      // An identical request may have been answered while this one waited.
      const answered = this.cached(key);
      if (answered) return answered;
      const response = await this.fetch(service, request, signal);
      if (cacheable(service, response)) this.keep(key, response, LIMITS[service].ttlMs);
      return response;
    }, signal);
  }

  /** The provider adapters' view of one service. */
  adapter(service: ServiceName, received: (bytes: number) => void = () => undefined): HttpFetch {
    return async (url, init) => {
      const { status, body, retryAfter } = await this.request(
        service,
        {
          method: init.method === 'POST' ? 'POST' : 'GET',
          url,
          contentType: init.headers?.['Content-Type'],
          body: init.body,
        },
        init.signal,
      );
      received(body.length);
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (name) => (name === 'Retry-After' ? retryAfter : null) },
        json: async () => JSON.parse(body) as unknown,
      };
    };
  }

  private async fetch(
    service: ServiceName,
    { method, url, contentType, body }: UpstreamRequest,
    caller?: AbortSignal,
  ): Promise<UpstreamResponse> {
    const timeout = AbortSignal.timeout(LIMITS[service].timeoutMs);
    const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
    try {
      const response = await this.send(url, {
        method,
        body,
        signal,
        redirect: 'error',
        headers: {
          'User-Agent': this.userAgent,
          ...(contentType ? { 'Content-Type': contentType } : {}),
        },
      });
      return {
        status: response.status,
        body: await readLimited(response),
        retryAfter: response.headers.get('Retry-After'),
      };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // The cause names the upstream address, which callers need not know.
      if (timeout.aborted) {
        throw new ApiError(504, 'upstream-timeout', 'The service took too long to answer.');
      }
      throw new ApiError(502, 'upstream-failed', 'The service could not be reached.');
    }
  }

  private cached(key: string): UpstreamResponse | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    this.cache.delete(key);
    if (entry.expires <= this.now()) {
      this.cacheBytes -= size(key, entry.response);
      return undefined;
    }
    this.cache.set(key, entry);
    return entry.response;
  }

  private keep(key: string, response: UpstreamResponse, ttlMs: number): void {
    const old = this.cache.get(key);
    if (old) this.cacheBytes -= size(key, old.response);
    this.cache.delete(key);
    this.cache.set(key, { response, expires: this.now() + ttlMs });
    this.cacheBytes += size(key, response);
    for (const [oldest, entry] of this.cache) {
      if (this.cacheBytes <= MAX_CACHE_BYTES) break;
      this.cache.delete(oldest);
      this.cacheBytes -= size(oldest, entry.response);
    }
  }
}

const size = (key: string, { body }: UpstreamResponse) => (key.length + body.length) * 2;

/** Only good answers. Overpass reports running out of time with a 200 and a remark. */
function cacheable(service: ServiceName, { status, body }: UpstreamResponse): boolean {
  if (status !== 200) return false;
  try {
    const value = JSON.parse(body) as { remark?: unknown } | null;
    return !(service === 'poi' && String(value?.remark ?? '').includes('runtime error'));
  } catch {
    return false;
  }
}

async function readLimited(response: Response): Promise<string> {
  if (!response.body) return '';
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) {
      // Leaving the loop cancels the body.
      throw new ApiError(502, 'upstream-too-large', 'The service sent too much data.');
    }
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

/** Runs a few tasks at a time, with a bounded queue. */
export class Gate {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly concurrency: number) {}

  /** Rejects with the reason of `signal` if it aborts before the task's turn. */
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.running < this.concurrency) {
      this.running++;
    } else {
      if (this.waiting.length >= MAX_WAITING) {
        throw new ApiError(503, 'busy', 'The server is busy. Try again shortly.', 5);
      }
      // The finishing task hands its place over.
      await new Promise<void>((resolve, reject) => {
        const leave = () => {
          this.waiting.splice(this.waiting.indexOf(turn), 1);
          reject(signal!.reason as Error);
        };
        const turn = () => {
          signal?.removeEventListener('abort', leave);
          resolve();
        };
        this.waiting.push(turn);
        signal?.addEventListener('abort', leave, { once: true });
      });
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
