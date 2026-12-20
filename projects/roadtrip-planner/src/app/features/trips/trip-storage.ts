/** Yjs documents persisted in IndexedDB and kept in step between open tabs. */
import { IndexeddbPersistence, clearDocument } from 'y-indexeddb';
import * as Y from 'yjs';

const OPEN_TIMEOUT_MS = 10_000;
const OTHER_TAB = Symbol('other tab');

type Message =
  | { readonly type: 'update'; readonly name: string; readonly update: Uint8Array }
  | { readonly type: 'deleted'; readonly name: string };

/** The browser did not store a change. The message is fit to show the user. */
export class StorageError extends Error {
  override readonly name = 'StorageError';
  constructor() {
    super('The change could not be saved. This browser may be out of storage space.');
  }
}

export interface StoredDoc {
  readonly name: string;
  readonly doc: Y.Doc;
  /** Resolves once every edit so far is committed; retries, then rejects with `StorageError`. */
  flush(): Promise<void>;
  /**
   * Flushes if it can, stops syncing and closes the database. Pass `discard` when the document is
   * being thrown away, so that anything unsaved in it is no longer reported.
   */
  close(discard?: boolean): Promise<void>;
}

/** True when an update arrived from another tab rather than from an edit here. */
export const fromOtherTab = (origin: unknown) => origin === OTHER_TAB;

/**
 * `y-indexeddb` never says whether a write worked, so each edit is also added to its update store
 * in a transaction of our own, whose outcome is known. Applying an update twice is harmless, and
 * the library's compaction removes the copies.
 */
function commit(persistence: IndexeddbPersistence, update: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    // Throws, and so rejects, if the database has been closed.
    const transaction = persistence.db!.transaction('updates', 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(new StorageError());
    transaction.objectStore('updates').add(update);
  });
}

export class TripStorage {
  /** Documents, open or closed, whose latest state did not all reach the database. */
  private readonly unsaved = new Set<object>();
  private readonly open = new Map<string, Set<Y.Doc>>();
  private readonly channel =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('roadtrip:trips');

  constructor(
    onDeleted: (name: string) => void,
    private readonly onUnsaved: (unsaved: boolean) => void,
  ) {
    this.channel?.addEventListener('message', ({ data }: MessageEvent<Message>) => {
      if (data.type === 'deleted') {
        onDeleted(data.name);
      } else {
        for (const doc of this.open.get(data.name) ?? []) {
          Y.applyUpdate(doc, data.update, OTHER_TAB);
        }
      }
    });
  }

  /**
   * Resolves once the stored state has loaded. Rejects if the browser will not store data. For a
   * database that is about to be written for the first time, pass `isNew` to fail at once rather
   * than after the timeout when writes fail.
   */
  async load(name: string, isNew = false): Promise<StoredDoc> {
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is not available');
    const doc = new Y.Doc();
    const persistence = new IndexeddbPersistence(name, doc);
    // Listen to other tabs from the start, so nothing they write while this loads is missed.
    const docs = this.open.get(name) ?? new Set();
    this.open.set(name, docs.add(doc));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // `whenSynced` never settles when the database cannot be opened or written.
      await Promise.race([
        persistence.whenSynced,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Storage did not open')), OPEN_TIMEOUT_MS);
          if (isNew) {
            // `set` resolves once the database is open; then try a real write.
            persistence
              .set('probe', 1)
              .then(() => commit(persistence, Y.encodeStateAsUpdate(new Y.Doc())))
              .catch(() => reject(new StorageError()));
          }
        }),
      ]);
    } catch (error) {
      docs.delete(doc);
      doc.destroy();
      throw error;
    } finally {
      clearTimeout(timer);
    }

    const token = {};
    let pending: Promise<unknown> = Promise.resolve();
    const save = (update: Uint8Array) => {
      // After a failure, later updates build on a lost one, so write the whole state.
      const whole = this.unsaved.has(token);
      const write = commit(persistence, whole ? Y.encodeStateAsUpdate(doc) : update).then(
        () => {
          if (whole) this.setUnsaved(token, false);
        },
        () => this.setUnsaved(token, true),
      );
      pending = Promise.all([pending, write]);
    };
    const flush = async () => {
      await pending;
      if (this.unsaved.has(token)) {
        save(Y.encodeStateAsUpdate(doc));
        await pending;
        if (this.unsaved.has(token)) throw new StorageError();
      }
    };
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      // The tab that made a change is the one that checks it was saved.
      if (origin === OTHER_TAB || origin === persistence) return;
      save(update);
      this.channel?.postMessage({ type: 'update', name, update } satisfies Message);
    });
    return {
      name,
      doc,
      flush,
      close: async (discard = false) => {
        if (discard) {
          await pending;
          this.setUnsaved(token, false);
        } else {
          await flush().catch(() => undefined);
        }
        docs.delete(doc);
        await persistence.destroy();
        doc.destroy();
      },
    };
  }

  /** Deletes a database that is closed here; other tabs are told to let go of it. */
  async delete(name: string): Promise<void> {
    this.channel?.postMessage({ type: 'deleted', name } satisfies Message);
    await clearDocument(name);
  }

  private setUnsaved(token: object, unsaved: boolean): void {
    if (unsaved) this.unsaved.add(token);
    else this.unsaved.delete(token);
    this.onUnsaved(this.unsaved.size > 0);
  }

  dispose(): void {
    this.channel?.close();
  }
}
