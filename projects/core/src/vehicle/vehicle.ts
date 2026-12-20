import { METERS_PER_MILE } from '../cost/estimate';
import { CHARGER_TYPES, type ChargerType } from '../providers/types';
import { TRIP_LIMITS, TripDataError } from '../trip-file/validate';

export const VEHICLE_LIMITS = {
  id: TRIP_LIMITS.id,
  name: 100,
  minMpg: 1,
  maxMpg: TRIP_LIMITS.mpg,
  minTankGallons: 1,
  maxTankGallons: 1000,
  minRangeMiles: 1,
  maxRangeMiles: 2000,
  minBatteryKwh: 1,
  maxBatteryKwh: 1000,
  minChargeKw: 1,
  maxChargeKw: 1000,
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

export interface ElectricVehicle {
  readonly id: string;
  readonly kind: 'electric';
  readonly name: string;
  /** US miles on a full battery. */
  readonly rangeMiles: number;
  /** Usable battery capacity. */
  readonly batteryKwh: number;
  /** The most power the car takes. */
  readonly maxChargeKw: number;
  /** The connectors it can use, adapters included. At least one. */
  readonly connectors: readonly ChargerType[];
}

export type Vehicle = FuelVehicle | ElectricVehicle;

/** A vehicle not yet saved. Distributes over the kinds. */
export type VehicleDraft = Vehicle extends infer V
  ? V extends Vehicle
    ? Omit<V, 'id'>
    : never
  : never;

/** How far a full tank or battery goes. */
export function vehicleRangeMeters(vehicle: Vehicle): number {
  const miles =
    vehicle.kind === 'electric' ? vehicle.rangeMiles : vehicle.mpg * vehicle.tankGallons;
  return miles * METERS_PER_MILE;
}

/** Fast charging slows sharply past this share of the battery, so a charge is taken to end here. */
export const CHARGE_TO = 0.8;
/** Rough average power over a charge, as a share of the car's peak. An assumption. */
export const AVERAGE_CHARGE_POWER = 0.65;

/** How far the vehicle gets after filling up or charging on the road. */
export function refillRangeMeters(vehicle: Vehicle): number {
  return vehicleRangeMeters(vehicle) * (vehicle.kind === 'electric' ? CHARGE_TO : 1);
}

/**
 * Estimated minutes to charge to `CHARGE_TO`, arriving with `remainingMeters` of range. Assumes a
 * charger at least as powerful as the car.
 */
export function estimateChargeMinutes(vehicle: ElectricVehicle, remainingMeters: number): number {
  const arrival = remainingMeters / vehicleRangeMeters(vehicle);
  const kwh = Math.max(0, CHARGE_TO - arrival) * vehicle.batteryKwh;
  return Math.ceil((kwh / (vehicle.maxChargeKw * AVERAGE_CHARGE_POWER)) * 60);
}

/** Validates an untrusted stored vehicle. Returns only the known fields; throws `TripDataError`. */
export function parseVehicle(value: unknown): Vehicle {
  const fail = (problem: string): never => {
    throw new TripDataError(`vehicle ${problem}`);
  };
  if (typeof value !== 'object' || value === null) return fail('must be an object');
  const fields = value as Record<string, unknown>;
  const { id, kind, name } = fields;
  const L = VEHICLE_LIMITS;
  const within = (field: string, min: number, max: number): number => {
    const n = fields[field];
    return typeof n === 'number' && n >= min && n <= max
      ? n
      : fail(`${field} must be a number from ${min} to ${max}`);
  };
  if (kind !== 'fuel' && kind !== 'electric') return fail('is of a kind this app does not know');
  if (typeof id !== 'string' || !id || id.length > L.id) return fail('has a bad id');
  if (typeof name !== 'string' || !name.trim() || name.length > L.name) {
    return fail(`name must be 1 to ${L.name} characters`);
  }
  if (kind === 'fuel') {
    return {
      id,
      kind,
      name,
      mpg: within('mpg', L.minMpg, L.maxMpg),
      tankGallons: within('tankGallons', L.minTankGallons, L.maxTankGallons),
    };
  }
  const connectors = fields['connectors'];
  // One this version does not know makes the whole entry unreadable, so that it is kept as is.
  if (
    !Array.isArray(connectors) ||
    !connectors.length ||
    !connectors.every((type) => (CHARGER_TYPES as readonly unknown[]).includes(type))
  ) {
    return fail(`connectors must list some of ${CHARGER_TYPES.join(', ')}`);
  }
  return {
    id,
    kind,
    name,
    rangeMiles: within('rangeMiles', L.minRangeMiles, L.maxRangeMiles),
    batteryKwh: within('batteryKwh', L.minBatteryKwh, L.maxBatteryKwh),
    maxChargeKw: within('maxChargeKw', L.minChargeKw, L.maxChargeKw),
    connectors: CHARGER_TYPES.filter((type) => connectors.includes(type)),
  };
}
