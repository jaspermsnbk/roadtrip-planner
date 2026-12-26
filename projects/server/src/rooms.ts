/**
 * Co-editing (F11). A room holds one trip as a Yjs document. The invite link carries the room's id
 * and a secret key; the key, in the `Authorization` header, is what it takes to read or write it.
 * Ending the room takes the owner token, which only its creator was given.
 */
import { TripDataError } from '@roadtrip/core';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import * as Y from 'yjs';
import {
  MAX_EDITOR_NAME,
  type Activity,
  type SyncResponse,
} from '../../roadtrip-planner/src/app/features/coediting/protocol';
import {
  inspectUpdates,
  newPartOf,
} from '../../roadtrip-planner/src/app/features/coediting/inspect-update';
import { checkSharedDoc } from '../../roadtrip-planner/src/app/features/coediting/shared-doc';
import { addActivity, describeChanges } from './activity';
import { ApiError } from './errors';
import type { MergeGuard } from './merge-guard';
import { bearer, jsonBody } from './request';
import type { Store } from './store';

export interface RoomDependencies {
  readonly store: Store;
  readonly maxRoomBytes: number;
  readonly guard: MergeGuard;
  readonly now: () => Date;
  /** The signed-in user a new room belongs to, if any. */
  readonly owner: (context: Context) => string | null;
  readonly limits: {
    readonly create: MiddlewareHandler;
    readonly end: MiddlewareHandler;
    readonly sync: MiddlewareHandler;
  };
  readonly body: MiddlewareHandler;
}

export function addRoomRoutes(
  app: Hono,
  { store, guard, maxRoomBytes, now, owner, limits, body }: RoomDependencies,
): void {
  const tooLarge = () =>
    new ApiError(413, 'too-large', 'This trip is too large to edit together on this server.');

  app.post('/api/rooms', limits.create, body, async (context) => {
    const userId = owner(context);
    const input = await fields(context);
    const initial = bytes(input['update'], 'update');
    inspect([initial]);
    await guard.check([initial]);
    const doc = new Y.Doc();
    apply(doc, initial);
    checkComplete(doc);
    check(doc);
    const state = Y.encodeStateAsUpdate(doc);
    if (state.length > maxRoomBytes) throw tooLarge();
    const at = now().toISOString();
    const log = addActivity([], editorName(input['name']), ['started editing together'], at);
    return context.json(store.createRoom(state, JSON.stringify(log), at, userId), 201);
  });

  app.post('/api/rooms/:id/sync', limits.sync, body, async (context) => {
    const id = context.req.param('id') ?? '';
    // Before the body is looked at, so that nothing is done for a caller without the key.
    store.checkRoomKey(id, bearer(context));
    const input = await fields(context);
    const theirs = bytes(input['sv'], 'sv');
    const update = input['update'] === undefined ? null : bytes(input['update'], 'update');
    const tried = update && (await rehearse(store, guard, id, bearer(context), update));
    // From here on nothing waits, so no other request can write in between.
    let revision = store.checkRoomKey(id, bearer(context));
    let changed = false;
    let content: { state: Uint8Array; activity: string } | undefined;
    if (tried) {
      content = tried.content;
      const doc = new Y.Doc();
      Y.applyUpdate(doc, content.state);
      const before = checkSharedDoc(doc);
      doc.on('update', () => (changed = true));
      apply(doc, tried.fresh);
      checkComplete(doc);
      if (changed) {
        const after = check(doc, before.id);
        const state = Y.encodeStateAsUpdate(doc);
        if (state.length > maxRoomBytes) throw tooLarge();
        const at = now().toISOString();
        const log = JSON.parse(content.activity) as Activity[];
        const texts = describeChanges(before, after);
        content = {
          state,
          activity: JSON.stringify(addActivity(log, editorName(input['name']), texts, at)),
        };
        revision = store.saveRoom(id, content.state, content.activity, at);
      }
    }
    if (!changed && input['revision'] === revision) return context.body(null, 204);
    const { state, activity } = content ?? store.roomContent(id);
    let missing: Uint8Array;
    try {
      missing = Y.diffUpdate(state, theirs);
    } catch {
      throw new ApiError(400, 'invalid-request', 'sv is not a state vector');
    }
    const answer: SyncResponse = {
      revision,
      sv: Buffer.from(Y.encodeStateVectorFromUpdate(state)).toString('base64'),
      update: Buffer.from(missing).toString('base64'),
      activity: JSON.parse(activity) as Activity[],
    };
    return context.json(answer);
  });

  app.delete('/api/rooms/:id', limits.end, (context) => {
    store.deleteRoom(context.req.param('id') ?? '', bearer(context));
    return context.body(null, 204);
  });
}

async function fields(context: Context): Promise<Record<string, unknown>> {
  const value = await jsonBody(context);
  return (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
}

function bytes(value: unknown, name: string): Uint8Array {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new ApiError(400, 'invalid-request', `${name} must be base64`);
  }
  return new Uint8Array(Buffer.from(value, 'base64'));
}

function apply(doc: Y.Doc, update: Uint8Array): void {
  try {
    Y.applyUpdate(doc, update);
  } catch {
    throw new ApiError(400, 'invalid-request', 'update is not a Yjs update');
  }
}

/**
 * Everything that must hold before an update is applied here, which blocks every request and cannot
 * be interrupted. Returns the part to apply and the room as it was tried on; should another change
 * arrive meanwhile, the trial is made again.
 */
async function rehearse(
  store: Store,
  guard: MergeGuard,
  id: string,
  key: string,
  update: Uint8Array,
): Promise<{ content: { state: Uint8Array; activity: string }; fresh: Uint8Array }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const revision = store.checkRoomKey(id, key);
    const content = store.roomContent(id);
    const fresh = readUpdate(() => newPartOf(content.state, update));
    inspect([content.state, fresh]);
    await guard.check([content.state, fresh]);
    if (store.checkRoomKey(id, key) === revision) return { content, fresh };
  }
  throw new ApiError(503, 'busy', 'The trip is changing too fast. Try again shortly.', 2);
}

/** Refuses what a trip cannot hold, or would be slow to merge. */
function inspect(updates: readonly Uint8Array[]): void {
  readUpdate(() => inspectUpdates(updates));
}

function readUpdate<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof TripDataError) throw new ApiError(422, 'invalid-trip', error.message);
    throw new ApiError(400, 'invalid-request', 'update is not a Yjs update');
  }
}

/** An update that builds on changes the document lacks would be held back, unchecked. */
function checkComplete(doc: Y.Doc): void {
  if (doc.store.pendingStructs || doc.store.pendingDs) {
    throw new ApiError(
      409,
      'incomplete',
      'The update builds on changes this server does not have.',
    );
  }
}

function check(doc: Y.Doc, tripId?: string) {
  try {
    return checkSharedDoc(doc, tripId);
  } catch (error) {
    if (!(error instanceof TripDataError)) throw error;
    throw new ApiError(422, 'invalid-trip', error.message);
  }
}

/** Shown to others: no control or direction-changing characters, and not too long. */
function editorName(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim() : '';
  return text.slice(0, MAX_EDITOR_NAME) || 'Someone';
}
