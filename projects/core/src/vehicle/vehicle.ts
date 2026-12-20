import { METERS_PER_MILE } from '../cost/estimate';
import { TRIP_LIMITS, TripDataError } from '../trip-file/validate';

export const VEHICLE_LIMITS = {
  id: TRIP_LIMITS.id,
  name: 100,
  minMpg: 1,
  maxMpg: TRIP_LIMITS.mpg,
  minTankGallons: 1,
  maxTankGallons: 1000,
} as const;

/** A car that burns fuel. */
export interface FuelVehicle {
  readonly id: string;
  /** Tells vehicle types apart; other types (electric) join `Vehicle`. */
  readonly kind: 'fuel';
  readonly name: string;
  /** US miles per gallon. */
  readonly mpg: number;
  /** US gallons. */
  readonly tankGallons: number;
}

export type Vehicle = FuelVehicle;

/** How far a full tank goes. */
export function vehicleRangeMeters({ mpg, tankGallons }: Vehicle): number {
  return mpg * tankGallons * METERS_PER_MILE;
}

/** Validates an untrusted stored vehicle. Returns only the known fields; throws `TripDataError`. */
export function parseVehicle(value: unknown): Vehicle {
  const fail = (problem: string): never => {
    throw new TripDataError(`vehicle ${problem}`);
  };
  if (typeof value !== 'object' || value === null) return fail('must be an object');
  const { id, kind, name, mpg, tankGallons } = value as Record<string, unknown>;
  const within = (n: unknown, min: number, max: number, field: string): number =>
    typeof n === 'number' && n >= min && n <= max
      ? n
      : fail(`${field} must be a number from ${min} to ${max}`);
  if (kind !== 'fuel') return fail('is of a kind this app does not know');
  if (typeof id !== 'string' || !id || id.length > VEHICLE_LIMITS.id) return fail('has a bad id');
  if (typeof name !== 'string' || !name.trim() || name.length > VEHICLE_LIMITS.name) {
    return fail(`name must be 1 to ${VEHICLE_LIMITS.name} characters`);
  }
  return {
    id,
    kind,
    name,
    mpg: within(mpg, VEHICLE_LIMITS.minMpg, VEHICLE_LIMITS.maxMpg, 'mpg'),
    tankGallons: within(
      tankGallons,
      VEHICLE_LIMITS.minTankGallons,
      VEHICLE_LIMITS.maxTankGallons,
      'tankGallons',
    ),
  };
}
