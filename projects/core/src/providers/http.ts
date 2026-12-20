import { ProviderError, type ProviderErrorCode } from './provider-error';
import type { RequestOptions } from './types';

/** The part of the standard `fetch` the adapters use. The caller passes it in. */
export type HttpFetch = (
  url: string,
  init: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
    readonly signal?: AbortSignal;
  },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface HttpProviderConfig {
  /** Service base URL; a trailing slash is ignored. */
  readonly baseUrl: string;
  readonly send: HttpFetch;
  /** Per request, including reading the body. */
  readonly timeoutMs?: number;
}

export const DEFAULT_TIMEOUT_MS = 20_000;

/** Fetches JSON, rejecting only with `ProviderError`. */
export async function requestJson(
  { baseUrl, send, timeoutMs = DEFAULT_TIMEOUT_MS }: HttpProviderConfig,
  path: string,
  init: Parameters<HttpFetch>[1],
  { signal }: RequestOptions = {},
  /** Lets a service name a better code than the HTTP status does. */
  errorCode?: (body: unknown) => ProviderErrorCode | undefined,
): Promise<unknown> {
  const aborted = () => new ProviderError('aborted', 'Request aborted');
  if (signal?.aborted) {
    throw aborted();
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort();
  }, timeoutMs);
  const interrupted = () =>
    signal?.aborted
      ? aborted()
      : timedOut
        ? new ProviderError('timeout', `No response within ${timeoutMs} ms`)
        : undefined;

  try {
    const url = baseUrl.replace(/\/+$/, '') + path;
    const response = await send(url, { ...init, signal: controller.signal }).catch(
      (cause: unknown) => {
        throw interrupted() ?? new ProviderError('network', 'Request failed', { cause });
      },
    );
    let body: unknown;
    try {
      body = await response.json();
    } catch (cause) {
      const interruption = interrupted();
      if (interruption) {
        throw interruption;
      }
      if (response.ok) {
        throw new ProviderError('invalid-response', 'Response is not JSON', { cause });
      }
    }
    if (!response.ok) {
      throw new ProviderError(
        errorCode?.(body) ?? statusCode(response.status),
        `HTTP ${response.status}${detail(body)}`,
        { cause: body, retryAfterSeconds: retryAfter(response.headers.get('Retry-After')) },
      );
    }
    return body;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function statusCode(status: number): ProviderErrorCode {
  if (status === 429) {
    return 'rate-limited';
  }
  if (status === 408 || status === 504) {
    return 'timeout';
  }
  // 404 means the endpoint is missing, usually a wrong base URL, not an empty result.
  return status === 404 || status >= 500 ? 'unavailable' : 'bad-request';
}

/** The service's own explanation, when it gives one. */
function detail(body: unknown): string {
  const { error, message } = asObject(body);
  const text = [error, message].find((value) => typeof value === 'string');
  return text ? `: ${text}` : '';
}

/** `Retry-After` is either seconds or an HTTP date. */
function retryAfter(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : undefined;
}

export function asObject(value: unknown): Record<string, unknown> {
  return (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
}

export function invalidResponse(what: string): ProviderError {
  return new ProviderError('invalid-response', `Unexpected response: ${what}`);
}
