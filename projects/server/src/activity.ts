/** Words for what a change did to a trip, so that "who changed what" is not the client's claim. */
import type { Stop, Trip } from '@roadtrip/core';
import type { Activity } from '../../roadtrip-planner/src/app/features/coediting/protocol';

export const MAX_ACTIVITY = 50;
/** Repeats within this, such as a note typed in bursts, are one entry. */
const REPEAT_MS = 5 * 60_000;
const MAX_PER_CHANGE = 8;
const MAX_STOP_NAME = 60;

const short = (name: string) =>
  name.length > MAX_STOP_NAME ? `${name.slice(0, MAX_STOP_NAME)}…` : name || 'a stop';
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

const STOP_FIELDS: readonly (readonly [keyof Stop, string])[] = [
  ['location', 'the location of'],
  ['overnight', 'the overnight setting of'],
  ['note', 'the note of'],
  ['visitMinutes', 'the visit time of'],
  ['links', 'the links of'],
  ['costs', 'the costs of'],
  ['refuel', 'the fuel stop setting of'],
  ['charge', 'the charging stop setting of'],
];

/** The moved stop when one move explains the new order; null when it takes more. */
function movedStop(before: readonly string[], after: readonly string[]): string | null {
  const first = before.findIndex((id, index) => after[index] !== id);
  // A single move takes the stop that was, or now is, at the first difference.
  const explains = (id: string) => {
    const rest = after.filter((other) => other !== id);
    return before.filter((other) => other !== id).every((other, index) => rest[index] === other);
  };
  return [before[first], after[first]].find(explains) ?? null;
}

export function describeChanges(before: Trip, after: Trip): string[] {
  const changes: string[] = [];
  if (before.name !== after.name) changes.push(`renamed the trip to ${short(after.name)}`);
  if (differs(before.settings, after.settings)) changes.push('changed the trip settings');
  const old = new Map(before.stops.map((stop) => [stop.id, stop]));
  const kept = new Set<string>();
  for (const stop of after.stops) {
    const was = old.get(stop.id);
    if (!was) {
      changes.push(`added ${short(stop.name)}`);
      continue;
    }
    kept.add(stop.id);
    if (was.name !== stop.name) changes.push(`renamed ${short(was.name)} to ${short(stop.name)}`);
    for (const [field, words] of STOP_FIELDS) {
      if (differs(was[field], stop[field])) changes.push(`changed ${words} ${short(stop.name)}`);
    }
  }
  for (const stop of before.stops) {
    if (!kept.has(stop.id)) changes.push(`removed ${short(stop.name)}`);
  }
  const order = (stops: readonly Stop[]) => stops.map(({ id }) => id).filter((id) => kept.has(id));
  const [from, to] = [order(before.stops), order(after.stops)];
  if (differs(from, to)) {
    const moved = movedStop(from, to);
    changes.push(moved ? `moved ${short(old.get(moved)!.name)}` : 'reordered the stops');
  }
  if (changes.length <= MAX_PER_CHANGE) return changes;
  const rest = changes.length - MAX_PER_CHANGE + 1;
  return [...changes.slice(0, MAX_PER_CHANGE - 1), `made ${rest} more changes`];
}

/** Oldest first. A repeat of a recent entry by the same name moves it to the end. */
export function addActivity(
  log: readonly Activity[],
  name: string,
  texts: readonly string[],
  at: string,
): Activity[] {
  const repeats = (entry: Activity) =>
    entry.name === name &&
    texts.includes(entry.text) &&
    Date.parse(at) - Date.parse(entry.at) < REPEAT_MS;
  return [
    ...log.filter((entry) => !repeats(entry)),
    ...texts.map((text) => ({ at, name, text })),
  ].slice(-MAX_ACTIVITY);
}
