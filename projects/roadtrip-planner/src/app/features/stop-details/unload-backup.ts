import type { Stop } from '@roadtrip/core';

/*
 * IndexedDB writes are asynchronous, and a reload can drop one started as the page unloads. So an
 * edit saved at that moment is also noted in `localStorage`, which is synchronous, for the next load.
 */

/** The fields that are saved late, each as the value before the edit and the value typed. */
interface Backup {
  note?: [string, string];
  visitMinutes?: [number, number];
}

export type Edit = Partial<Pick<Stop, 'note' | 'visitMinutes'>>;

const key = (tripId: string, stopId: string) => `roadtrip:unsaved:${tripId}:${stopId}`;

function read(name: string): Backup {
  try {
    return (JSON.parse(localStorage.getItem(name) ?? 'null') as Backup | null) ?? {};
  } catch {
    return {};
  }
}

/** `stop` is as stored before the edit. */
export function backUp(tripId: string, stop: Stop, edit: Edit): void {
  const name = key(tripId, stop.id);
  const backup = read(name);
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
 * The edits that did not reach storage, forgetting the backup. A field that no longer holds the old
 * value was either saved after all or changed since, and is left alone.
 */
export function takeBackup(tripId: string, stop: Stop): Edit | null {
  const name = key(tripId, stop.id);
  const { note, visitMinutes } = read(name);
  if (!note && !visitMinutes) return null;
  try {
    localStorage.removeItem(name);
  } catch {
    // Harmless: applying it again changes nothing.
  }
  const edit: Edit = {
    ...(note && note[0] === stop.note ? { note: note[1] } : {}),
    ...(visitMinutes && visitMinutes[0] === stop.visitMinutes
      ? { visitMinutes: visitMinutes[1] }
      : {}),
  };
  return Object.keys(edit).length ? edit : null;
}
