import { SHARE_VERSION, TripDataError, decodeShareTrip, type Trip } from '@roadtrip/core';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ServerConfig } from './config';
import { ApiError, notFound } from './errors';
import { USER_HEADER, addAccountRoutes } from './account';
import { publicId, readUser } from './identity';
import { geocodingRequest, poiRequest, routingRequest } from './proxy';
import { MergeGuard } from './merge-guard';
import { RateLimiter, clientKey } from './rate-limit';
import { bearer, jsonBody, requireOrigin } from './request';
import { addRoomRoutes } from './rooms';
import type { Store } from './store';
import { Planner, costOfTrip, tripFromInput } from './trips';
import type { ServiceName, Upstream, UpstreamRequest } from './upstream';

export interface AppDependencies {
  readonly config: ServerConfig;
  readonly store: Store;
  readonly upstream: Upstream;
  /** The address of the connection's other end. */
  readonly remoteAddress?: (context: Context) => string | undefined;
  readonly now?: () => Date;
  readonly guard?: MergeGuard;
}

export function createApp({
  config,
  store,
  upstream,
  remoteAddress = () => undefined,
  now = () => new Date(),
  guard = new MergeGuard(),
}: AppDependencies): Hono {
  const app = new Hono();
  const planner = new Planner(config, upstream);

  /** Who is asking, as far as limits go. */
  const client = (context: Context): string => {
    const forwarded = config.trustProxy
      ? context.req.header('X-Forwarded-For')?.split(',').at(-1)?.trim()
      : undefined;
    return clientKey(forwarded || remoteAddress(context) || 'unknown');
  };
  const limit = (perMinute: number): MiddlewareHandler => {
    const limiter = new RateLimiter(perMinute, () => now().getTime());
    return async (context, next) => {
      const wait = limiter.take(client(context));
      if (wait) throw new ApiError(429, 'rate-limited', 'Too many requests.', wait);
      await next();
    };
  };
  const reads = limit(config.rateLimits.read);
  const writes = limit(config.rateLimits.write);
  const upstreamCalls = limit(config.rateLimits.upstream);
  const smallBody = bodyLimit({
    maxSize: config.maxBodyBytes,
    onError: () => {
      throw new ApiError(413, 'too-large', `The request is over ${config.maxBodyBytes} bytes.`);
    },
  });

  app.use(async (context, next) => {
    await next();
    context.header('X-Content-Type-Options', 'nosniff');
    context.header('Referrer-Policy', 'no-referrer');
    // A revoked trip must not live on in a cache.
    context.header('Cache-Control', 'no-store');
  });
  if (config.corsOrigins.length) {
    app.use(
      cors({
        origin: config.corsOrigins.includes('*') ? '*' : [...config.corsOrigins],
        allowMethods: ['GET', 'POST', 'PUT', 'DELETE'],
        allowHeaders: ['Content-Type', 'Authorization', USER_HEADER],
        exposeHeaders: ['Retry-After'],
        maxAge: 600,
      }),
    );
  }

  app.onError((error, context) => {
    if (error instanceof ApiError) {
      if (error.retryAfterSeconds !== undefined) {
        context.header('Retry-After', String(error.retryAfterSeconds));
      }
      return context.json({ error: { code: error.code, message: error.message } }, error.status);
    }
    if (error instanceof TripDataError) {
      return context.json({ error: { code: 'invalid-trip', message: error.message } }, 400);
    }
    console.error(error);
    return context.json({ error: { code: 'internal', message: 'Something went wrong.' } }, 500);
  });
  app.notFound((context) =>
    context.json({ error: { code: 'not-found', message: 'Not found.' } }, 404),
  );

  /** Whose new item this is. Signed in, only a known page may make one in their name. */
  const owner = (context: Context): string | null => {
    const user = readUser(context.req.raw.headers, config.authHeaders);
    if (user) requireOrigin(context, config.corsOrigins);
    return user?.id ?? null;
  };

  app.get('/health', (context) => context.json({ ok: true, version: config.version }));

  app.get('/api/me', reads, (context) => {
    const user = readUser(context.req.raw.headers, config.authHeaders);
    // The id the proxy sent stays here. The app gets a hash of it, to tell one user from another.
    return context.json({
      user: user && { id: publicId(user.id), name: user.name, email: user.email },
    });
  });

  // Share service: stores the text of a share link, which holds the whole trip.
  app.post('/api/shares', writes, smallBody, async (context) => {
    const userId = owner(context);
    const body = (await jsonBody(context)) as { data?: unknown } | null;
    const data = body?.data;
    if (typeof data !== 'string') {
      throw new ApiError(400, 'invalid-request', `data must be a share text (${SHARE_VERSION}.…)`);
    }
    await decodeShareTrip(data);
    const { id, token } = store.create('share', data, now().toISOString(), userId);
    return context.json({ id, token }, 201);
  });
  app.get('/api/shares/:id', reads, (context) =>
    context.json({ data: store.get('share', context.req.param('id')) }),
  );
  app.delete('/api/shares/:id', writes, (context) => {
    store.delete('share', context.req.param('id'), bearer(context));
    return context.body(null, 204);
  });

  // Co-editing (F11). A message holds at most a whole document in base64.
  const maxMessage = Math.ceil(config.maxRoomBytes / 3) * 4 + 4096;
  addRoomRoutes(app, {
    store,
    guard,
    now,
    owner,
    client,
    maxRoomBytes: config.maxRoomBytes,
    limits: { create: writes, end: writes, sync: limit(config.rateLimits.sync) },
    body: bodyLimit({
      maxSize: maxMessage,
      onError: () => {
        throw new ApiError(413, 'too-large', `The request is over ${maxMessage} bytes.`);
      },
    }),
  });

  // Trips kept in a signed-in user's account (F19). Autosaves have their own write allowance.
  addAccountRoutes(app, {
    config,
    store,
    limits: { reads, writes: limit(config.rateLimits.write) },
    body: smallBody,
    now,
  });

  // Public API (F6).
  const trip = (context: Context): Trip =>
    JSON.parse(store.get('trip', context.req.param('id') ?? '')) as Trip;
  app.post('/api/v1/trips', writes, smallBody, async (context) => {
    const userId = owner(context);
    const created = tripFromInput(await jsonBody(context), now().toISOString(), config.maxApiStops);
    const { id, token } = store.create(
      'trip',
      JSON.stringify(created),
      now().toISOString(),
      userId,
    );
    return context.json({ id, token, trip: created }, 201);
  });
  app.get('/api/v1/trips/:id', reads, (context) => context.json({ trip: trip(context) }));
  app.delete('/api/v1/trips/:id', writes, (context) => {
    store.delete('trip', context.req.param('id'), bearer(context));
    return context.body(null, 204);
  });
  app.get('/api/v1/trips/:id/itinerary', upstreamCalls, async (context) => {
    const stored = trip(context);
    const { route, schedule } = await planner.plan(stored, context.req.raw.signal);
    return context.json({
      distanceMeters: route?.distanceMeters ?? 0,
      durationSeconds: route?.durationSeconds ?? 0,
      stops: stored.stops.map(({ id, name, location }) => ({ id, name, location })),
      days: schedule?.days ?? [],
    });
  });
  app.get('/api/v1/trips/:id/cost', upstreamCalls, async (context) => {
    const stored = trip(context);
    const estimate = await costOfTrip(stored, planner, context.req.raw.signal);
    return context.json({ currency: stored.settings.currency, ...estimate });
  });

  // Provider proxy. Point the web app's service URLs at `/proxy/<service>`.
  const forward = async (
    context: Context,
    service: ServiceName,
    base: string,
    request: (base: string) => UpstreamRequest,
  ) => {
    if (!base) throw notFound();
    const { status, body, retryAfter } = await upstream.request(service, request(base));
    if (retryAfter && /^[\w ,:]{1,40}$/.test(retryAfter)) {
      context.header('Retry-After', retryAfter);
    }
    if (status === 200) {
      // Never the upstream's content type: a web page must not be shown as one of ours.
      return context.body(body, 200, { 'Content-Type': 'application/json' });
    }
    if (status < 400 || status > 599) {
      throw new ApiError(502, 'upstream-failed', 'The service gave an unexpected answer.');
    }
    // The upstream's own words stay here; the planner only needs Valhalla's error number.
    return context.json(
      {
        error: { code: 'upstream-error', message: 'The service did not accept the request.' },
        ...(service === 'routing' ? errorNumber(body) : {}),
      },
      status as ContentfulStatusCode,
    );
  };
  // Another site's page can send these as plain text without asking first, though not read them.
  const knownPages: MiddlewareHandler = async (context, next) => {
    if (!config.corsOrigins.includes('*')) requireOrigin(context, config.corsOrigins);
    await next();
  };
  for (const path of ['/route', '/sources_to_targets']) {
    app.post(`/proxy/routing${path}`, knownPages, upstreamCalls, smallBody, async (context) => {
      const text = await context.req.text();
      return forward(context, 'routing', config.routingUrl, (base) =>
        routingRequest(base, path, text),
      );
    });
  }
  for (const path of ['/api', '/reverse'] as const) {
    app.get(`/proxy/geocoding${path}`, upstreamCalls, (context) =>
      forward(context, 'geocoding', config.geocodingUrl, (base) =>
        geocodingRequest(base, path, new URL(context.req.url).searchParams),
      ),
    );
  }
  app.post('/proxy/poi', knownPages, upstreamCalls, smallBody, async (context) => {
    const form = await context.req.text();
    return forward(context, 'poi', config.poiUrl, (url) => poiRequest(url, form));
  });

  return app;
}

function errorNumber(body: string): { error_code?: number } {
  try {
    const { error_code } = JSON.parse(body) as { error_code?: unknown };
    return Number.isInteger(error_code) ? { error_code: error_code as number } : {};
  } catch {
    return {};
  }
}
