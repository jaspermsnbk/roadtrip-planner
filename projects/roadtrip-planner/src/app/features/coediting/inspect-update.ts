/**
 * Looks at Yjs updates before they are applied. `Y.applyUpdate` runs to the end once started, and
 * for a crafted update the time it takes grows with the square of the size, so what it would cost is
 * worked out first. Used by the server and the app. No Angular and no DOM.
 *
 * A trip document is made of maps only, so every other shape (lists, text, other root types) is
 * refused. That leaves one expensive case: several values written over the same earlier one. Yjs
 * orders those by client id, and to place one it walks past every value written by, or on top of,
 * those from lower ids. That walk is counted here, exactly, before anything is applied.
 */
import { TripDataError } from '@roadtrip/core';
import * as Y from 'yjs';

export const UPDATE_LIMITS = {
  /**
   * Every page load that edits is a new Yjs client, and a document remembers them all, so this is
   * the number of editing sessions a shared trip can live through.
   */
  clients: 10_000,
  /** Values ever written, more or less; an edit writes about two. */
  structs: 100_000,
  deleteRanges: 100_000,
  /** Steps Yjs may spend placing concurrent values. Edits by real people cost a few each. */
  mergeSteps: 2_000_000,
} as const;

const ROOTS = new Set(['meta', 'settings', 'stops']);

/** The update builds on values that nothing here holds, so Yjs would set it aside to wait. */
export class IncompleteUpdateError extends TripDataError {}

interface Entry {
  readonly client: number;
  readonly clock: number;
  readonly length: number;
  /** Null for a struct that only fills clocks (deleted and collected). */
  readonly item: Y.Item | null;
  /** The map and key written to; null if none. Undefined until worked out. */
  key?: string | null;
  /** The entry and clock this value was written over. */
  over?: { readonly entry: Entry; readonly clock: number };
  resolving?: boolean;
}

/** A value, or a run of them, in the tree of what was written over what. */
interface Node {
  readonly client: number;
  readonly children: Node[];
  size: number;
}

function refuse(problem: string): never {
  throw new TripDataError(problem);
}

/**
 * The part of `update` that the document does not have yet. Yjs also works on the structs it already
 * has (it finds, and cuts up, what they were written over), so they are taken out before an update is
 * inspected, and what is left is what gets applied. A change sent again is thereby harmless.
 */
export function newPartOf(state: Uint8Array, update: Uint8Array): Uint8Array {
  checkLengths(Y.decodeUpdate(update).structs);
  return Y.diffUpdate(update, Y.encodeStateVectorFromUpdate(state));
}

/** Yjs works on a struct of no length like on any other, and no editor writes one. */
function checkLengths(structs: readonly { readonly length: number }[]): void {
  if (structs.some((struct) => !(struct.length > 0))) refuse('the update holds empty values');
}

/**
 * `updates` in the order they will be applied, the document's own state first. Throws
 * `TripDataError` for what is not an acceptable change to a trip, `IncompleteUpdateError` for one
 * that would have to wait for other changes, and any error for what is not an update at all. A state
 * given with changes to it is not itself checked for waiting. No update may repeat what an earlier
 * one holds: see `newPartOf`.
 */
export function inspectUpdates(updates: readonly Uint8Array[]): void {
  const clients = collect(updates);
  const entries = [...clients.values()].flat();
  for (const entry of entries) resolve(clients, entry);
  if (mergeSteps(clients, entries) > UPDATE_LIMITS.mergeSteps) {
    refuse('the changes are too tangled to merge');
  }
  checkNothingWaits(updates, clients);
}

/**
 * Yjs holds back what builds on values it has not got, and trying to place it can take seconds.
 * Here each client's values are placed in order for as long as what they build on has been; a value
 * of a change (not of the state it is made to) that is never reached would wait, as would a deletion
 * of one that nothing holds.
 */
function checkNothingWaits(
  updates: readonly Uint8Array[],
  clients: ReadonlyMap<number, Entry[]>,
): void {
  const state = updates.length > 1 ? updates[0] : null;
  const held = state ? Y.parseUpdateMeta(state).to : new Map<number, number>();
  /** The clock each client's values have been placed up to. */
  const placed = new Map<number, number>();
  /**
   * Clients held up, by the value each needs placed. Each is woken only by that one: waking on any
   * progress of its client would look at the same waiters over and over, in quadratic time.
   */
  const blocked = new Map<Entry, number[]>();
  const next = new Map<number, number>();
  const ready = [...clients.keys()];
  while (ready.length) {
    const client = ready.pop()!;
    const list = clients.get(client)!;
    let i = next.get(client) ?? 0;
    for (; i < list.length; i++) {
      const entry = list[i];
      const { clock, length, item } = entry;
      // The state's own values are taken as they are.
      if (clock >= (held.get(client) ?? 0)) {
        // A gap before it.
        if (clock > (placed.get(client) ?? 0)) break;
        const needed = item && unplaced(item, client, placed);
        if (needed) {
          // One that nothing holds is never placed, so there is nothing to be woken by.
          const value = find(clients, needed.client, needed.clock);
          if (value) {
            const waiting = blocked.get(value);
            if (waiting) waiting.push(client);
            else blocked.set(value, [client]);
          }
          break;
        }
      }
      placed.set(client, clock + length);
      for (const other of blocked.get(entry) ?? []) ready.push(other);
      blocked.delete(entry);
    }
    next.set(client, i);
  }
  for (const [client, list] of clients) {
    if (next.get(client)! < list.length) wait();
  }
  for (const update of state ? updates.slice(1) : updates) {
    for (const [client, ranges] of Y.decodeUpdate(update).ds.clients) {
      if (ranges.some(({ clock, len }) => clock + len > (placed.get(client) ?? 0))) wait();
    }
  }
}

/** A value that `item` builds on and that has not been placed, if any. */
function unplaced(item: Y.Item, client: number, placed: Map<number, number>): Y.ID | null {
  // As decoded: the parent is a root's name, an item's id, or null.
  const parent = item.parent as Y.ID | string | null;
  for (const id of [item.origin, typeof parent === 'string' ? null : parent]) {
    // Its own earlier values are placed, or it would not have been reached.
    if (id && id.client !== client && id.clock >= (placed.get(id.client) ?? 0)) return id;
  }
  return null;
}

function wait(): never {
  throw new IncompleteUpdateError('the update builds on changes that are missing');
}

/** What each client wrote, in clock order, leaving out what an earlier update already holds. */
function collect(updates: readonly Uint8Array[]): Map<number, Entry[]> {
  const clients = new Map<number, Entry[]>();
  const known = new Map<number, number>();
  let structCount = 0;
  for (const update of updates) {
    const { structs, ds } = Y.decodeUpdate(update);
    checkLengths(structs);
    const seen = new Map<number, number>();
    let current: number | undefined;
    for (const struct of structs) {
      const { client, clock } = struct.id;
      // Yjs keeps only the last section of a client, so there must be one, in order, and it must
      // start after what is already there.
      if (
        client !== current
          ? seen.has(client) || clock < (known.get(client) ?? 0)
          : clock < seen.get(client)!
      ) {
        refuse('the update repeats itself');
      }
      current = client;
      const end = clock + struct.length;
      seen.set(client, end);
      if (++structCount > UPDATE_LIMITS.structs) refuse('the trip has too long a history');
      if (struct instanceof Y.Skip) continue;
      let list = clients.get(client);
      if (!list) {
        clients.set(client, (list = []));
        if (clients.size > UPDATE_LIMITS.clients) {
          refuse('too many editing sessions have changed this trip');
        }
      }
      list.push({
        client,
        clock,
        length: struct.length,
        item: struct instanceof Y.Item ? checkItem(struct) : null,
      });
    }
    for (const [client, end] of seen) known.set(client, end);
    checkDeletions(ds.clients);
  }
  return clients;
}

/** Only what a `Y.Map` of plain values and maps writes. */
function checkItem(item: Y.Item): Y.Item {
  const { content, parent, parentSub, origin, rightOrigin, length } = item;
  const plain =
    content instanceof Y.ContentDeleted ||
    // One value: a longer run could be cut up by deletions, at a high price.
    (content instanceof Y.ContentAny && length === 1) ||
    (content instanceof Y.ContentType && content.type instanceof Y.Map);
  // `rightOrigin` is only set by insertions into lists.
  if (!plain || rightOrigin) refuse('the update holds something a trip does not');
  if (!origin) {
    if (typeof parent === 'string' && !ROOTS.has(parent)) {
      refuse('the update holds something a trip does not');
    }
    if (parent === null || parentSub === null) refuse('the update writes to a list');
  }
  return item;
}

function checkDeletions(clients: Map<number, { clock: number; len: number }[]>): void {
  let count = 0;
  for (const ranges of clients.values()) {
    count += ranges.length;
    if (count > UPDATE_LIMITS.deleteRanges) refuse('the update deletes in too many places');
    let end = 0;
    for (const { clock, len } of [...ranges].sort((a, b) => a.clock - b.clock)) {
      // Overlapping ranges would have Yjs walk the same values again and again.
      if (clock < end) refuse('the update repeats itself');
      end = clock + len;
    }
  }
}

function find(
  clients: ReadonlyMap<number, Entry[]>,
  client: number,
  clock: number,
): Entry | undefined {
  const list = clients.get(client);
  if (!list) return undefined;
  let low = 0;
  let high = list.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const entry = list[middle];
    if (clock < entry.clock) high = middle - 1;
    else if (clock >= entry.clock + entry.length) low = middle + 1;
    else return entry;
  }
  return undefined;
}

/** Sets `key` and `over`, following what was written over what. No recursion: chains are long. */
function resolve(clients: Map<number, Entry[]>, first: Entry): void {
  const stack = [first];
  while (stack.length) {
    const entry = stack.at(-1)!;
    const { item, client } = entry;
    if (entry.key !== undefined || !item) {
      entry.key ??= null;
      stack.pop();
      continue;
    }
    const { origin, parentSub } = item;
    // As decoded: the root's name or an item's id, never the type itself.
    const parent = item.parent as Y.ID | string | null;
    for (const id of [origin, typeof parent === 'string' ? null : parent]) {
      // Yjs does not expect a client to build on what it has yet to write.
      if (id && id.client === client && id.clock >= item.id.clock) {
        refuse('the update is out of order');
      }
    }
    const target = origin && find(clients, origin.client, origin.clock);
    if (target && target.key === undefined && target.item && !entry.resolving) {
      entry.resolving = true;
      stack.push(target);
      continue;
    }
    stack.pop();
    // Written over something missing, collected or circular: Yjs does not merge it into a map.
    let key: string | null;
    if (origin) {
      key = target?.key ?? null;
      if (target) entry.over = { entry: target, clock: origin.clock };
    } else {
      const map = typeof parent === 'string' ? parent : `${parent!.client}:${parent!.clock}`;
      key = JSON.stringify([map, parentSub]);
    }
    entry.key = key;
  }
}

/** How many values Yjs may walk past, in all, to put these in order. */
function mergeSteps(clients: Map<number, Entry[]>, entries: readonly Entry[]): number {
  let steps = 0;
  // Where runs must be cut, as something was written over a value inside them.
  const cuts = new Map<Entry, Set<number>>();
  for (const { key, over } of entries) {
    if (!key || !over || over.clock === over.entry.clock + over.entry.length - 1) continue;
    let set = cuts.get(over.entry);
    if (!set) cuts.set(over.entry, (set = new Set()));
    if (!set.has(over.clock)) {
      set.add(over.clock);
      // Cutting shifts the rest of that client's list.
      steps += clients.get(over.entry.client)!.length;
    }
  }

  const roots = new Map<string, Node>();
  const heads = new Map<Entry, Node>();
  const ends = new Map<Entry, Map<number, Node>>();
  const node = (client: number): Node => ({ client, children: [], size: 1 });
  for (const entry of entries) {
    if (!entry.key) continue;
    const head = node(entry.client);
    heads.set(entry, head);
    const byEnd = new Map<number, Node>();
    let last = head;
    for (const clock of [...(cuts.get(entry) ?? [])].sort((a, b) => a - b)) {
      byEnd.set(clock, last);
      const rest = node(entry.client);
      last.children.push(rest);
      last = rest;
    }
    byEnd.set(entry.clock + entry.length - 1, last);
    ends.set(entry, byEnd);
  }
  for (const entry of entries) {
    const head = heads.get(entry);
    if (!head) continue;
    const below = entry.over && ends.get(entry.over.entry)?.get(entry.over.clock);
    if (below) {
      below.children.push(head);
    } else {
      let root = roots.get(entry.key!);
      if (!root) roots.set(entry.key!, (root = node(0)));
      root.children.push(head);
    }
  }

  for (const root of roots.values()) {
    // Parents before children; summed up in reverse.
    const order = [root];
    for (let i = 0; i < order.length; i++) {
      for (const child of order[i].children) order.push(child);
    }
    for (let i = order.length - 1; i >= 0; i--) {
      const { children } = order[i];
      if (!children.length) continue;
      children.sort((a, b) => a.client - b.client);
      let total = 0;
      let lower = 0;
      for (let j = 0; j < children.length; j++) {
        if (j && children[j].client !== children[j - 1].client) lower = total;
        steps += lower;
        total += children[j].size;
      }
      order[i].size += total;
    }
    // Each further first value of a key has Yjs walk back to the start of them all.
    steps += (root.children.length - 1) * (root.size - 1);
  }
  return steps;
}
