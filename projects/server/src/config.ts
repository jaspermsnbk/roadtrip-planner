import type { AuthHeaders } from './identity';

/** Everything the server reads from the environment. */
export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly dbPath: string;
  /** Origins allowed to call from a browser; `['*']` allows any. Empty: same origin only. */
  readonly corsOrigins: readonly string[];
  /** Upstream base URLs without a trailing slash; '' leaves that service off. */
  readonly routingUrl: string;
  readonly geocodingUrl: string;
  readonly poiUrl: string;
  /** Take the client address from the last `X-Forwarded-For` entry, set by your reverse proxy. */
  readonly trustProxy: boolean;
  /** The authenticating proxy's identity headers; off unless `sub` is named. */
  readonly authHeaders: AuthHeaders;
  /** Largest request body. A share link's text is compressed, so this holds very large trips. */
  readonly maxBodyBytes: number;
  /** Total size of everything stored; further writes are refused. */
  readonly maxStorageBytes: number;
  /** Most one user's account trips may take, within `maxStorageBytes`. */
  readonly maxUserStorageBytes: number;
  /** Most stops in a trip given to the API, which routes it on your router. */
  readonly maxApiStops: number;
  /** Most kilometers, stop to stop in a straight line, in a trip the API will route. */
  readonly maxApiRouteKm: number;
  /** Longest the API spends routing one trip, waiting included. */
  readonly maxRoutingSeconds: number;
  /** Requests per client per minute. */
  readonly rateLimits: {
    readonly read: number;
    readonly write: number;
    readonly upstream: number;
    /** Co-editing exchanges; each open editor makes about 30. */
    readonly sync: number;
  };
  /** Largest co-edited trip, as a Yjs document. */
  readonly maxRoomBytes: number;
  /** Sent upstream; public services ask to be able to tell who is calling. */
  readonly userAgent: string;
  /** Which build this is, as `GET /health` reports it. `dev` outside a release image. */
  readonly version: string;
}

type Env = Readonly<Record<string, string | undefined>>;

function integer(env: Env, name: string, fallback: number, min = 1, max = 2 ** 40): number {
  const text = env[name]?.trim();
  if (!text) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function httpUrl(name: string, text: string): URL {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new Error(`${name} must be an http or https address without a user name`);
  }
  return url;
}

function upstream(env: Env, name: string): string {
  const text = env[name]?.trim();
  if (!text) return '';
  const url = httpUrl(name, text);
  if (url.search || url.hash) throw new Error(`${name} must not have a query or fragment`);
  return url.href.replace(/\/+$/, '');
}

function headerName(env: Env, name: string): string {
  const text = env[name]?.trim() ?? '';
  if (text && !/^[\w-]{1,100}$/.test(text)) throw new Error(`${name} must be a header name`);
  return text;
}

/** Throws with a message naming the variable, so that a mistake stops the server at start. */
export function readConfig(env: Env): ServerConfig {
  const corsOrigins = (env['CORS_ORIGINS'] ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => (origin === '*' ? origin : httpUrl('CORS_ORIGINS', origin).origin));
  return {
    host: env['HOST']?.trim() || '127.0.0.1',
    port: integer(env, 'PORT', 8787, 0, 65_535),
    dbPath: env['DB_PATH']?.trim() || 'data/roadtrip.sqlite',
    corsOrigins,
    routingUrl: upstream(env, 'ROUTING_URL'),
    geocodingUrl: upstream(env, 'GEOCODING_URL'),
    poiUrl: upstream(env, 'POI_URL'),
    trustProxy: env['TRUST_PROXY'] === '1' || env['TRUST_PROXY'] === 'true',
    authHeaders: {
      sub: headerName(env, 'AUTH_HEADER_SUB'),
      name: headerName(env, 'AUTH_HEADER_NAME'),
      email: headerName(env, 'AUTH_HEADER_EMAIL'),
    },
    maxBodyBytes: integer(env, 'MAX_BODY_BYTES', 1_000_000),
    maxStorageBytes: integer(env, 'MAX_STORAGE_BYTES', 500_000_000),
    maxUserStorageBytes: integer(env, 'MAX_USER_STORAGE_BYTES', 10_000_000),
    maxApiStops: integer(env, 'MAX_API_STOPS', 500),
    maxApiRouteKm: integer(env, 'MAX_API_ROUTE_KM', 20_000),
    maxRoutingSeconds: integer(env, 'MAX_ROUTING_SECONDS', 60, 1, 600),
    rateLimits: {
      read: integer(env, 'RATE_LIMIT_READ', 120),
      write: integer(env, 'RATE_LIMIT_WRITE', 20),
      upstream: integer(env, 'RATE_LIMIT_UPSTREAM', 120),
      sync: integer(env, 'RATE_LIMIT_SYNC', 600),
    },
    maxRoomBytes: integer(env, 'MAX_ROOM_BYTES', 1_000_000),
    userAgent: env['USER_AGENT']?.trim() || 'roadtrip-planner-server',
    version: env['APP_VERSION']?.trim() || 'dev',
  };
}
