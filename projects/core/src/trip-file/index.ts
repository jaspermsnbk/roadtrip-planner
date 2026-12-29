import type { Trip } from '../model';
import { TripDataError, parseTrip } from './validate';

export * from './validate';

/** Marks a file as ours. */
export const TRIP_FILE_FORMAT = 'roadtrip-planner/trip';
/** Version of the envelope; the trip inside has its own `schemaVersion`. */
export const TRIP_FILE_VERSION = 1;
/** Check a file's size against this before reading it. */
export const MAX_TRIP_FILE_BYTES = 10_000_000;

/**
 * `now` is passed in (ISO 8601). Whatever this returns, `parseTripFile` accepts: it throws
 * `TripDataError` rather than write a file that could not be imported.
 */
export function serializeTripFile(trip: Trip, now: string): string {
  const file = {
    format: TRIP_FILE_FORMAT,
    version: TRIP_FILE_VERSION,
    exportedAt: now,
    trip: parseTrip(trip),
  };
  // Not indented, to leave as much of the limit as possible for the trip.
  const content = JSON.stringify(file);
  if (new TextEncoder().encode(content).length > MAX_TRIP_FILE_BYTES) {
    throw new TripDataError(
      'This trip is too large to export (the limit is 10 MB). Shorten notes or remove stops.',
    );
  }
  return content;
}

/** Reads an untrusted trip file. Throws `TripDataError` with a message fit to show the user. */
export function parseTripFile(content: string): Trip {
  if (content.length > MAX_TRIP_FILE_BYTES) {
    throw new TripDataError('This file is too large to be a trip file (the limit is 10 MB).');
  }
  let file: unknown;
  try {
    file = JSON.parse(content);
  } catch {
    throw new TripDataError('This file is not a trip file: it is not valid JSON.');
  }
  const envelope = typeof file === 'object' && file !== null ? file : {};
  const { format, version, trip } = envelope as Record<string, unknown>;
  if (format !== TRIP_FILE_FORMAT) {
    throw new TripDataError('This file is not a Road Trip Planner trip file.');
  }
  if (version !== TRIP_FILE_VERSION) {
    throw new TripDataError(
      'This trip file version is not supported. It may come from a newer version of this app.',
    );
  }
  try {
    return parseTrip(trip);
  } catch (error) {
    if (!(error instanceof TripDataError)) throw error;
    throw new TripDataError(`This trip file is not valid: ${error.message}.`);
  }
}

/** Marks a file holding several trips, such as everything in an account. */
export const TRIPS_FILE_FORMAT = 'roadtrip-planner/trips';
/** Largest file of several trips. A single trip's file stays within `MAX_TRIP_FILE_BYTES`. */
export const MAX_BACKUP_FILE_BYTES = 50_000_000;

/** Like `serializeTripFile`, for several trips in one file. */
export function serializeTripsFile(
  trips: readonly unknown[],
  now: string,
  /** Kept in the file as given, for the record: `parseBackupFile` reads only the trips. */
  vehicles: readonly unknown[] = [],
): string {
  const file = {
    format: TRIPS_FILE_FORMAT,
    version: TRIP_FILE_VERSION,
    exportedAt: now,
    trips: trips.map((trip) => parseTrip(trip)),
    ...(vehicles.length ? { vehicles } : {}),
  };
  const content = JSON.stringify(file);
  if (new TextEncoder().encode(content).length > MAX_BACKUP_FILE_BYTES) {
    throw new TripDataError('These trips are too large for one file (the limit is 50 MB).');
  }
  return content;
}

/**
 * Reads an untrusted file of one trip or several. All or nothing: throws `TripDataError` if any
 * trip in it is not valid.
 */
export function parseBackupFile(content: string): Trip[] {
  if (content.length > MAX_BACKUP_FILE_BYTES) {
    throw new TripDataError('This file is too large to be a trip file (the limit is 50 MB).');
  }
  let file: unknown;
  try {
    file = JSON.parse(content);
  } catch {
    throw new TripDataError('This file is not a trip file: it is not valid JSON.');
  }
  const envelope = typeof file === 'object' && file !== null ? file : {};
  const { format, version, trips } = envelope as Record<string, unknown>;
  if (format !== TRIPS_FILE_FORMAT) return [parseTripFile(content)];
  if (version !== TRIP_FILE_VERSION || !Array.isArray(trips)) {
    throw new TripDataError(
      'This trip file version is not supported. It may come from a newer version of this app.',
    );
  }
  try {
    return trips.map((trip) => parseTrip(trip));
  } catch (error) {
    if (!(error instanceof TripDataError)) throw error;
    throw new TripDataError(`This trip file is not valid: ${error.message}.`);
  }
}
