import {
  COST_CATEGORIES,
  TRIP_SCHEMA_VERSION,
  isWebUrl,
  type CostCategory,
  type LngLat,
  type ReferenceLink,
  type Stop,
  type StopCost,
  type Trip,
  type TripSettings,
} from '../model';

/**
 * Upper bounds for untrusted trip data, in UTF-16 units for strings. There is deliberately no cap on
 * the number of stops, links or costs: the size of the whole file or link bounds those.
 */
export const TRIP_LIMITS = {
  id: 64,
  name: 200,
  note: 20_000,
  url: 2048,
  title: 200,
  label: 200,
  visitMinutes: 525_600,
  amount: 1_000_000_000,
  travelers: 1000,
  mpg: 1000,
  fuelPricePerGallon: 1000,
} as const;

/** Trip data that breaks a rule. The message says where and why. */
export class TripDataError extends Error {
  override readonly name = 'TripDataError';
}

function fail(path: string, problem: string): never {
  throw new TripDataError(`${path} ${problem}`);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(path, 'must be an object');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, path: string, max: number): string {
  if (typeof value !== 'string') fail(path, 'must be text');
  if (value.length > max) fail(path, `is longer than ${max} characters`);
  return value;
}

function id(value: unknown, path: string): string {
  const result = text(value, path, TRIP_LIMITS.id);
  if (!/^[\w-]+$/.test(result) || result === '__proto__') fail(path, 'is not a valid id');
  return result;
}

function num(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !(value >= min && value <= max)) {
    fail(path, `must be a number from ${min} to ${max}`);
  }
  return value;
}

function whole(value: unknown, path: string, min: number, max: number): number {
  const result = num(value, path, min, max);
  if (!Number.isInteger(result)) fail(path, 'must be a whole number');
  return result;
}

function bool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'must be true or false');
  return value;
}

function list<T extends { readonly id: string }>(
  value: unknown,
  path: string,
  parse: (item: unknown, path: string) => T,
): T[] {
  if (!Array.isArray(value)) fail(path, 'must be a list');
  const seen = new Set<string>();
  return value.map((item: unknown, index) => {
    const result = parse(item, `${path}[${index}]`);
    if (seen.has(result.id)) fail(`${path}[${index}].id`, 'is used twice');
    seen.add(result.id);
    return result;
  });
}

function location(value: unknown, path: string): LngLat {
  const { lng, lat } = record(value, path);
  return { lng: num(lng, `${path}.lng`, -180, 180), lat: num(lat, `${path}.lat`, -90, 90) };
}

export function parseLink(value: unknown, path = 'link'): ReferenceLink {
  const link = record(value, path);
  const url = text(link['url'], `${path}.url`, TRIP_LIMITS.url);
  // The prefix check rejects forms like `http:page`, which a browser treats as relative.
  if (!/^https?:\/\//i.test(url) || !isWebUrl(url)) {
    fail(`${path}.url`, 'must be an http or https link');
  }
  const title = link['title'];
  return {
    id: id(link['id'], `${path}.id`),
    url,
    ...(title === undefined ? {} : { title: text(title, `${path}.title`, TRIP_LIMITS.title) }),
  };
}

export function parseCost(value: unknown, path = 'cost'): StopCost {
  const cost = record(value, path);
  const category = cost['category'] as CostCategory;
  if (!COST_CATEGORIES.includes(category)) fail(`${path}.category`, 'is not a known category');
  const label = cost['label'];
  return {
    id: id(cost['id'], `${path}.id`),
    category,
    amount: num(cost['amount'], `${path}.amount`, 0, TRIP_LIMITS.amount),
    ...(label === undefined ? {} : { label: text(label, `${path}.label`, TRIP_LIMITS.label) }),
  };
}

export function parseStop(value: unknown, path = 'stop'): Stop {
  const stop = record(value, path);
  const refuel = stop['refuel'];
  const charge = stop['charge'];
  return {
    id: id(stop['id'], `${path}.id`),
    name: text(stop['name'], `${path}.name`, TRIP_LIMITS.name),
    location: location(stop['location'], `${path}.location`),
    overnight: bool(stop['overnight'], `${path}.overnight`),
    note: text(stop['note'], `${path}.note`, TRIP_LIMITS.note),
    visitMinutes: whole(stop['visitMinutes'], `${path}.visitMinutes`, 0, TRIP_LIMITS.visitMinutes),
    links: list(stop['links'], `${path}.links`, parseLink),
    costs: list(stop['costs'], `${path}.costs`, parseCost),
    ...(refuel === undefined ? {} : { refuel: bool(refuel, `${path}.refuel`) }),
    ...(charge === undefined ? {} : { charge: bool(charge, `${path}.charge`) }),
  };
}

function isCalendarDate(value: string): boolean {
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

export function parseSettings(value: unknown, path = 'settings'): TripSettings {
  const settings = record(value, path);
  const dayStartTime = text(settings['dayStartTime'], `${path}.dayStartTime`, 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dayStartTime)) {
    fail(`${path}.dayStartTime`, 'must be a time like 09:00');
  }
  const date = settings['departureDate'];
  if (
    date !== null &&
    !(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && isCalendarDate(date))
  ) {
    fail(`${path}.departureDate`, 'must be a date like 2026-05-01, or null');
  }
  const currency = text(settings['currency'], `${path}.currency`, 3);
  if (!/^[A-Z]{3}$/.test(currency)) fail(`${path}.currency`, 'must be a three-letter code');
  const price = settings['fuelPricePerGallon'];
  const mpg = num(settings['mpg'], `${path}.mpg`, 0, TRIP_LIMITS.mpg);
  if (mpg === 0) fail(`${path}.mpg`, 'must be more than 0');
  return {
    roundTrip: bool(settings['roundTrip'], `${path}.roundTrip`),
    maxDriveMinutesPerDay: whole(
      settings['maxDriveMinutesPerDay'],
      `${path}.maxDriveMinutesPerDay`,
      1,
      1440,
    ),
    dayStartTime,
    departureDate: date,
    currency,
    travelers: whole(settings['travelers'], `${path}.travelers`, 1, TRIP_LIMITS.travelers),
    mpg,
    fuelPricePerGallon:
      price === null
        ? null
        : num(price, `${path}.fuelPricePerGallon`, 0, TRIP_LIMITS.fuelPricePerGallon),
    maxDetourMinutes: whole(settings['maxDetourMinutes'], `${path}.maxDetourMinutes`, 0, 1440),
  };
}

function timestamp(value: unknown, path: string): string {
  const result = text(value, path, 40);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(result) || Number.isNaN(Date.parse(result))) {
    fail(path, 'must be an ISO 8601 time');
  }
  return result;
}

export function parseTripName(value: unknown, path = 'name'): string {
  const name = text(value, path, TRIP_LIMITS.name);
  if (!name.trim()) fail(path, 'must not be empty');
  return name;
}

/** Validates an untrusted trip. Returns a fresh value holding only the known fields. */
export function parseTrip(value: unknown, path = 'trip'): Trip {
  const trip = record(value, path);
  const version = trip['schemaVersion'];
  if (version !== TRIP_SCHEMA_VERSION) {
    if (typeof version === 'number' && version > TRIP_SCHEMA_VERSION) {
      fail(path, 'was made by a newer version of this app');
    }
    fail(`${path}.schemaVersion`, 'is not supported');
  }
  return {
    schemaVersion: TRIP_SCHEMA_VERSION,
    id: id(trip['id'], `${path}.id`),
    name: parseTripName(trip['name'], `${path}.name`),
    stops: list(trip['stops'], `${path}.stops`, parseStop),
    settings: parseSettings(trip['settings'], `${path}.settings`),
    createdAt: timestamp(trip['createdAt'], `${path}.createdAt`),
    updatedAt: timestamp(trip['updatedAt'], `${path}.updatedAt`),
  };
}
