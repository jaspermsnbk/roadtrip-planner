/**
 * Trips kept in a signed-in user's account (F19). Every query is by the caller's id, so someone
 * else's trip is simply not there.
 */
import { parseTrip } from '@roadtrip/core';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { ServerConfig } from './config';
import { ApiError } from './errors';
import { requireUser } from './identity';
import { jsonBody, requireOrigin } from './request';
import type { Store } from './store';

export interface AccountDependencies {
  readonly config: Pick<ServerConfig, 'authHeaders' | 'corsOrigins'>;
  readonly store: Store;
  readonly limits: { readonly reads: MiddlewareHandler; readonly writes: MiddlewareHandler };
  readonly body: MiddlewareHandler;
}

export function addAccountRoutes(
  app: Hono,
  { config, store, limits: { reads, writes }, body }: AccountDependencies,
): void {
  // Reads too: a proxy that knows people without cookies would let any allowed page read them. A
  // `*` in CORS_ORIGINS never matches here.
  const caller = (context: Context): string => {
    requireOrigin(context, config.corsOrigins);
    return requireUser(context.req.raw.headers, config.authHeaders).id;
  };

  app.get('/api/account/trips', reads, (context) =>
    context.json({ trips: store.listTrips(caller(context)) }),
  );

  app.get('/api/account/trips/:id', reads, (context) => {
    const { data, revision } = store.getTrip(caller(context), context.req.param('id'));
    return context.json({ trip: JSON.parse(data) as unknown, revision });
  });

  app.put('/api/account/trips/:id', writes, body, async (context) => {
    const userId = caller(context);
    const input = ((await jsonBody(context)) ?? {}) as { trip?: unknown; revision?: unknown };
    const expected = input.revision ?? null;
    if (expected !== null && typeof expected !== 'string') {
      throw new ApiError(400, 'invalid-request', 'revision must be text or null');
    }
    const trip = parseTrip(input.trip);
    if (trip.id !== context.req.param('id')) {
      throw new ApiError(400, 'invalid-request', 'trip.id is not the id in the address');
    }
    const { revision, created } = store.saveTrip(userId, trip.id, JSON.stringify(trip), expected);
    return context.json({ revision }, created ? 201 : 200);
  });

  app.delete('/api/account/trips/:id', writes, (context) => {
    store.deleteTrip(caller(context), context.req.param('id'), context.req.query('revision'));
    return context.body(null, 204);
  });
}
