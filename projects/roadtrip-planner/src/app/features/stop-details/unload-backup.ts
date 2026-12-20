import type { Stop, Trip } from '@roadtrip/core';

/*
 * IndexedDB writes are asynchronous, and a reload can drop one started as the page unloads. So an
 * edit saved at that moment is also noted in `localStorage`, which is synchronous, for the next load.
 */

/** The fields that are saved late, each as the value before the edit and the value typed. */
interface Backup {
  /** The trip's `updatedAt` before each edit backed up here, the first one first. */
  since?: string[];
  note?: [string, string];
  visitMinutes?: [number, number];
}

export type Edit = Partial<Pick<Stop, 'note' | 'visitMinutes'>>;

const PREFIX = 'roadtrip:unsaved:';
const key = (tripId: string, stopId: string) => `${PREFIX}${tripId}:${stopId}`;

function read(name: string): Backup {
  try {
    return (JSON.parse(localStorage.getItem(name) ?? 'null') as Backup | null) ?? {};
  } catch {
    return {};
  }
}

function remove(name: string): void {
  try {
    localStorage.removeItem(name);
  } catch {
    // Harmless: `takeBackup` will not apply it over a later change.
  }
}

/** `trip` and `stop` are as stored before the edit. */
export function backUp(trip: Trip, stop: Stop, edit: Edit): void {
  const name = key(trip.id, stop.id);
  const backup = read(name);
  backup.since = [...(backup.since ?? []), trip.updatedAt];
  if (edit.note !== undefined) backup.note = [stop.note, edit.note];
  if (edit.visitMinutes !== undefined) {
    backup.visitMinutes = [stop.visitMinutes, edit.visitMinutes];
  }
  try {
    localStorage.setItem(name, JSON.stringify(backup));
  } catch {
    // Blocked or full: the ordinary save is all there is.
  }
}

/**
 * The edits that did not reach storage, forgetting the backup. None apply once the trip has changed
 * since: the edit was saved after all, or it has been overtaken, perhaps by deleting what was typed.
 */
export function takeBackup(trip: Trip, stop: Stop): Edit | null {
  const name = key(trip.id, stop.id);
  const { since, note, visitMinutes } = read(name);
  if (!since) return null;
  remove(name);
  if (!since.includes(trip.updatedAt)) return null;
  const edit: Edit = {
    ...(note && note[0] === stop.note ? { note: note[1] } : {}),
    ...(visitMinutes && visitMinutes[0] === stop.visitMinutes
      ? { visitMinutes: visitMinutes[1] }
      : {}),
  };
  return Object.keys(edit).length ? edit : null;
}

/** Forgets what was typed for trips that are gone, and for stops no longer in the open trip. */
export function dropBackups(tripIds: readonly string[], open: Trip): void {
  let names: string[];
  try {
    names = Object.keys(localStorage).filter((name) => name.startsWith(PREFIX));
  } catch {
    return;
  }
  for (const name of names) {
    const [tripId, stopId] = name.slice(PREFIX.length).split(':');
    const gone =
      tripId === open.id ? !open.stops.some(({ id }) => id === stopId) : !tripIds.includes(tripId);
    if (gone) remove(name);
  }
}
