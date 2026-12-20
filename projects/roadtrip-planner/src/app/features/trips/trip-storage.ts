/** Yjs documents persisted in IndexedDB and kept in step between open tabs. */
import { IndexeddbPersistence, clearDocument } from 'y-indexeddb';
import * as Y from 'yjs';

const OPEN_TIMEOUT_MS = 10_000;
const RETRY_MS = 5_000;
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
   * Flushes, stops syncing and closes the database. A document that cannot be saved is kept: it
   * goes on retrying, and `load` returns it again. Pass `discard` to throw it away instead.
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
    try {
      transaction.objectStore('updates').add(update);
      // Without this the commit waits for a round trip to the page, which a reload cuts short.
      transaction.commit();
    } catch {
      reject(new StorageError());
    }
  });
}

/** The stored updates of an existing database, read without writing anything. */
function readUpdates(name: string): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Storage did not open')), OPEN_TIMEOUT_MS);
    const fail = (error: unknown) => {
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error('Storage could not be read'));
    };
    const request = indexedDB.open(name);
    // There is no such database: leave none behind.
    request.onupgradeneeded = () => request.transaction!.abort();
    request.onerror = () => fail(request.error);
    request.onsuccess = () => {
      const db = request.result;
      try {
        const all = db.transaction('updates', 'readonly').objectStore('updates').getAll();
        all.onsuccess = () => {
          clearTimeout(timer);
          resolve(all.result as Uint8Array[]);
        };
        all.onerror = () => fail(all.error);
      } catch (error) {
        fail(error);
      } finally {
        db.close();
      }
    };
  });
}

export class TripStorage {
  /** Documents whose latest state did not all reach the database, each with its `flush`. */
  private readonly unsaved = new Map<object, () => Promise<void>>();
  /** Closed by their user but not yet saved. */
  private readonly kept = new Map<string, StoredDoc>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly open = new Map<string, Set<Y.Doc>>();
  private readonly channel =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('roadtrip:trips');

  constructor(
    onDeleted: (name: string) => void,
    private readonly onUnsaved: (unsaved: boolean) => void,
  ) {
    this.channel?.addEventListener('message', ({ data }: MessageEvent<Message>) => {
      if (data.type === 'deleted') {
        void this.discard(data.name);
        onDeleted(data.name);
      } else {
        for (const doc of this.open.get(data.name) ?? []) {
          Y.applyUpdate(doc, data.update, OTHER_TAB);
        }
      }
    });
  }

  /**
   * Resolves once the stored state has loaded. When writes fail, an existing document still loads,
   * so that it can be read and deleted; with `isNew` (nothing stored yet) that rejects instead.
   * Rejects if the browser will not open the database.
   */
  async load(name: string, isNew = false): Promise<StoredDoc> {
    const kept = this.kept.get(name);
    if (kept) {
      this.kept.delete(name);
      // A good moment to try again; `unsaved` says how it went.
      void kept.flush().catch(() => undefined);
      return kept;
    }
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is not available');
    const doc = new Y.Doc();
    const persistence = new IndexeddbPersistence(name, doc);
    // Listen to other tabs from the start, so nothing they write while this loads is missed.
    const docs = this.open.get(name) ?? new Set();
    this.open.set(name, docs.add(doc));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // `whenSynced` never settles when the database cannot be opened or written.
      const writable = await Promise.race([
        persistence.whenSynced.then(() => true),
        new Promise<boolean>((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Storage did not open')), OPEN_TIMEOUT_MS);
          // `set` resolves once the database is open; then try a real write.
          persistence
            .set('probe', 1)
            .then(() => commit(persistence, Y.encodeStateAsUpdate(new Y.Doc())))
            .catch(() => resolve(false));
        }),
      ]);
      if (!writable) {
        if (isNew) throw new StorageError();
        // With the persistence as origin, nothing read here is written or sent again.
        for (const update of await readUpdates(name)) Y.applyUpdate(doc, update, persistence);
      }
    } catch (error) {
      docs.delete(doc);
      doc.destroy();
      throw error;
    } finally {
      clearTimeout(timer);
    }

    const token = {};
    /** Set once the document is being thrown away: nothing about it is saved or retried after. */
    let discarded = false;
    let pending: Promise<unknown> = Promise.resolve();
    const save = (update: Uint8Array) => {
      if (discarded) return;
      // After a failure, later updates build on a lost one, so write the whole state.
      const whole = this.unsaved.has(token);
      const write = commit(persistence, whole ? Y.encodeStateAsUpdate(doc) : update).then(
        () => {
          if (whole) this.setSaved(token);
        },
        () => {
          if (!discarded) this.setUnsaved(token, flush);
        },
      );
      pending = pending.then(() => write);
    };
    const flush = async () => {
      await pending;
      if (!discarded && this.unsaved.has(token)) {
        save(Y.encodeStateAsUpdate(doc));
        await pending;
        if (!discarded && this.unsaved.has(token)) throw new StorageError();
      }
    };
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      // The tab that made a change is the one that checks it was saved.
      if (origin === OTHER_TAB || origin === persistence) return;
      save(update);
      this.channel?.postMessage({ type: 'update', name, update } satisfies Message);
    });
    const stored: StoredDoc = {
      name,
      doc,
      flush,
      close: async (discard = false) => {
        if (discard) {
          discarded = true;
          await pending;
          this.setSaved(token);
        } else {
          try {
            await flush();
          } catch {
            this.kept.set(name, stored);
            return;
          }
        }
        docs.delete(doc);
        await persistence.destroy();
        doc.destroy();
      },
    };
    return stored;
  }

  /** The current contents of a saved document that is not open. Writes nothing. */
  async read(name: string): Promise<Y.Doc> {
    const kept = this.kept.get(name);
    if (kept) return kept.doc;
    const doc = new Y.Doc();
    for (const update of await readUpdates(name)) Y.applyUpdate(doc, update);
    return doc;
  }

  /** Deletes a database that is closed here; other tabs are told to let go of it. */
  async delete(name: string): Promise<void> {
    await this.discard(name);
    this.channel?.postMessage({ type: 'deleted', name } satisfies Message);
    await clearDocument(name);
  }

  dispose(): void {
    clearTimeout(this.retryTimer);
    this.channel?.close();
  }

  private async discard(name: string): Promise<void> {
    const kept = this.kept.get(name);
    this.kept.delete(name);
    await kept?.close(true);
  }

  private setUnsaved(token: object, flush: () => Promise<void>): void {
    this.unsaved.set(token, flush);
    this.onUnsaved(true);
    this.scheduleRetry();
  }

  private setSaved(token: object): void {
    this.unsaved.delete(token);
    this.onUnsaved(this.unsaved.size > 0);
  }

  private scheduleRetry(): void {
    this.retryTimer ??= setTimeout(async () => {
      await Promise.all([...this.unsaved.values()].map((flush) => flush().catch(() => undefined)));
      this.retryTimer = undefined;
      // Those that are saved now can be closed for good.
      for (const [name, stored] of [...this.kept]) {
        await stored.flush().then(
          async () => {
            // `load` may have taken it back meanwhile.
            if (this.kept.delete(name)) await stored.close();
          },
          () => undefined,
        );
      }
      if (this.unsaved.size > 0) this.scheduleRetry();
    }, RETRY_MS);
  }
}
