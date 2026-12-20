/**
 * The check on a co-edited trip document, run by the server before it keeps a change and by the app
 * before it applies one. Nothing about another editor or a server is taken on trust. No Angular and
 * no DOM: the server imports this file.
 */
import { TripDataError, parseTrip, type Trip } from '@roadtrip/core';
import * as Y from 'yjs';
import { readTrip } from '../trips/trip-doc';

/** The trip in `doc`, or `TripDataError`. With `tripId`, the trip must still be that one. */
export function checkSharedDoc(doc: Y.Doc, tripId?: string): Trip {
  let trip: Trip;
  try {
    checkShape(doc);
    trip = parseTrip(readTrip(doc));
  } catch (error) {
    // Reading a document of the wrong shape can fail in any way.
    throw error instanceof TripDataError ? error : new TripDataError('the trip cannot be read');
  }
  if (tripId !== undefined && trip.id !== tripId) throw new TripDataError('trip.id has changed');
  return trip;
}

/** What `readTrip` would silently convert or misread. */
function checkShape(doc: Y.Doc): void {
  const meta = doc.getMap('meta');
  for (const key of ['name', 'createdAt', 'updatedAt']) {
    if (typeof meta.get(key) !== 'string') throw new TripDataError(`trip.${key} must be text`);
  }
  for (const stop of doc.getMap('stops').values()) {
    if (!(stop instanceof Y.Map)) throw new TripDataError('a stop must be a map');
    for (const kind of ['links', 'costs']) {
      const items: unknown = stop.get(kind);
      if (!(items instanceof Y.Map)) throw new TripDataError(`a stop's ${kind} must be a map`);
      for (const item of items.values()) {
        // An `id` field would replace the key that edits find the item by.
        if (!(item instanceof Y.Map) || item.has('id')) {
          throw new TripDataError(`a stop's ${kind} are not valid`);
        }
      }
    }
  }
}
