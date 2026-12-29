/**
 * Trips and vehicles kept in a signed-in user's account (F19). Every query is by the caller's id, so someone
 * else's trip is simply not there.
 */
import {
  TripDataError,
  parseTrip,
  parseVehicle,
  serializeTripsFile,
  type Vehicle,
} from '@roadtrip/core';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { ServerConfig } from './config';
import { ApiError } from './errors';
import { publicId, requireUser } from './identity';
import { jsonBody, requireOrigin } from './request';
import type { Store } from './store';

/** Optional. The `user.id` of `/api/me` that the request is meant for. */
export const USER_HEADER = 'X-Roadtrip-User';

export interface AccountDependencies {
  readonly config: Pick<ServerConfig, 'authHeaders' | 'corsOrigins'>;
  readonly store: Store;
  readonly limits: { readonly reads: MiddlewareHandler; readonly writes: MiddlewareHandler };
  readonly body: MiddlewareHandler;
  readonly now: () => Date;
}

export function addAccountRoutes(
  app: Hono,
  { config, store, limits: { reads, writes }, body, now }: AccountDependencies,
): void {
  // Reads too: a proxy that knows people without cookies would let any allowed page read them. A
  // `*` in CORS_ORIGINS never matches here.
  const caller = (context: Context): string => {
    requireOrigin(context, config.corsOrigins);
    const { id } = requireUser(context.req.raw.headers, config.authHeaders);
    // The cookie decides who a request is from, and it can change under a page that is open. The
    // page names who it means, so that one person's trip never lands in another's account.
    const meant = context.req.header(USER_HEADER);
    if (meant !== undefined && meant !== publicId(id)) {
      throw new ApiError(409, 'user-changed', 'Someone else is signed in now.');
    }
    return id;
  };

  app.get('/api/account/trips', reads, (context) => {
    const userId = caller(context);
    return context.json({ trips: store.listTrips(userId), ...store.usage(userId) });
  });

  // All the user's trips, as one file that the web app can import. Their vehicles go along.
  app.get('/api/account/export', reads, (context) => {
    const userId = caller(context);
    const trips = store.tripData(userId).map((data) => JSON.parse(data) as unknown);
    const vehicles = store.listVehicles(userId).map(({ data }) => JSON.parse(data) as unknown);
    const file = serializeTripsFile(trips, now().toISOString(), vehicles);
    return context.body(file, 200, { 'Content-Type': 'application/json' });
  });

  app.delete('/api/account', writes, (context) => {
    store.deleteAccount(caller(context));
    return context.body(null, 204);
  });

  app.get('/api/account/trips/:id', reads, (context) => {
    const { data, revision } = store.getTrip(caller(context), context.req.param('id'));
    return context.json({ trip: JSON.parse(data) as unknown, revision });
  });

  /** The body of a save, and the revision it replaces. */
  const saved = async (context: Context) => {
    const input = ((await jsonBody(context)) ?? {}) as {
      trip?: unknown;
      vehicle?: unknown;
      revision?: unknown;
    };
    const expected = input.revision ?? null;
    if (expected !== null && typeof expected !== 'string') {
      throw new ApiError(400, 'invalid-request', 'revision must be text or null');
    }
    return { input, expected };
  };

  app.put('/api/account/trips/:id', writes, body, async (context) => {
    const userId = caller(context);
    const { input, expected } = await saved(context);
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

  // Stored as sent, so that one a newer server took is still given out whole by this one.
  app.get('/api/account/vehicles', reads, (context) => {
    const vehicles = store.listVehicles(caller(context)).map(({ id, data, revision }) => ({
      id,
      revision,
      vehicle: JSON.parse(data) as unknown,
    }));
    return context.json({ vehicles });
  });

  app.put('/api/account/vehicles/:id', writes, body, async (context) => {
    const userId = caller(context);
    const { input, expected } = await saved(context);
    const vehicle = readVehicle(input.vehicle);
    if (vehicle.id !== context.req.param('id')) {
      throw new ApiError(400, 'invalid-request', 'vehicle.id is not the id in the address');
    }
    const data = JSON.stringify(vehicle);
    const { revision, created } = store.saveVehicle(userId, vehicle.id, data, expected);
    return context.json({ revision }, created ? 201 : 200);
  });

  app.delete('/api/account/vehicles/:id', writes, (context) => {
    store.deleteVehicle(caller(context), context.req.param('id'), context.req.query('revision'));
    return context.body(null, 204);
  });
}

function readVehicle(value: unknown): Vehicle {
  try {
    return parseVehicle(value);
  } catch (error) {
    if (!(error instanceof TripDataError)) throw error;
    throw new ApiError(400, 'invalid-vehicle', error.message);
  }
}
