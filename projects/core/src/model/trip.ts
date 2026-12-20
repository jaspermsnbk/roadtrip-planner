import type { LngLat } from './geo';

/** Bump when a change to `Trip` needs a migration of saved or shared data. */
export const TRIP_SCHEMA_VERSION = 1;

/** A plain, immutable, JSON-serializable value. Derived data (route, days, totals) is not stored. */
export interface Trip {
  readonly schemaVersion: typeof TRIP_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  /** In driving order: the first is the start and, unless `settings.roundTrip`, the last is the end. */
  readonly stops: readonly Stop[];
  readonly settings: TripSettings;
  /** ISO 8601 timestamps. */
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Stop {
  readonly id: string;
  readonly name: string;
  readonly location: LngLat;
  /** True when the traveler sleeps here. Suggested overnights become stops once kept or moved. */
  readonly overnight: boolean;
  readonly note: string;
  /** Planned time at the stop, in whole minutes. */
  readonly visitMinutes: number;
  readonly links: readonly ReferenceLink[];
  readonly costs: readonly StopCost[];
  /** A gas or diesel vehicle fills up here. Absent means no. */
  readonly refuel?: boolean;
  /** An electric vehicle charges here. Absent means no. Apart from `refuel`: one is not the other. */
  readonly charge?: boolean;
}

export interface ReferenceLink {
  readonly id: string;
  /** http or https only; check with `isWebUrl`. */
  readonly url: string;
  readonly title?: string;
}

export const COST_CATEGORIES = ['lodging', 'activity', 'food', 'parking', 'other'] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];

/** A cost entered by hand. */
export interface StopCost {
  readonly id: string;
  readonly category: CostCategory;
  /** In `TripSettings.currency`, major units (12.5 is $12.50). */
  readonly amount: number;
  readonly label?: string;
}

export interface TripSettings {
  /** Loop: the route returns to the first stop. */
  readonly roundTrip: boolean;
  readonly maxDriveMinutesPerDay: number;
  /** Local time, `HH:MM` 24-hour. */
  readonly dayStartTime: string;
  /** Local date, `YYYY-MM-DD`; null when undecided. */
  readonly departureDate: string | null;
  /** ISO 4217 code. */
  readonly currency: string;
  /** People splitting the cost; at least 1. */
  readonly travelers: number;
  /** US miles per gallon. */
  readonly mpg: number;
  /** User override per US gallon; null means use the estimate. */
  readonly fuelPricePerGallon: number | null;
  readonly maxDetourMinutes: number;
}

export const DEFAULT_TRIP_SETTINGS: TripSettings = {
  roundTrip: false,
  maxDriveMinutesPerDay: 6 * 60,
  dayStartTime: '09:00',
  departureDate: null,
  currency: 'USD',
  travelers: 1,
  mpg: 25,
  fuelPricePerGallon: null,
  maxDetourMinutes: 20,
};
