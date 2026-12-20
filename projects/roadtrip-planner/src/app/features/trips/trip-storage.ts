/** Yjs documents persisted in IndexedDB and kept in step between open tabs. */
import { IndexeddbPersistence, clearDocument } from 'y-indexeddb';
import * as Y from 'yjs';

const OPEN_TIMEOUT_MS = 10_000;
const OTHER_TAB = Symbol('other tab');

type Message =
  | { readonly type: 'update'; readonly name: string; readonly update: Uint8Array }
  | { readonly type: 'deleted'; readonly name: string };

export interface StoredDoc {
  readonly name: string;
  readonly doc: Y.Doc;
  /** Stops syncing and closes the database. */
  close(): Promise<void>;
}

/** True when an update arrived from another tab rather than from an edit here. */
export const fromOtherTab = (origin: unknown) => origin === OTHER_TAB;

export class TripStorage {
  private readonly open = new Map<string, Set<Y.Doc>>();
  private readonly channel =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('roadtrip:trips');

  constructor(onDeleted: (name: string) => void) {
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

  /** Resolves once the stored state has loaded. Rejects if the browser will not store data. */
  async load(name: string): Promise<StoredDoc> {
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is not available');
    const doc = new Y.Doc();
    const persistence = new IndexeddbPersistence(name, doc);
    // Listen to other tabs from the start, so nothing they write while this loads is missed.
    const docs = this.open.get(name) ?? new Set();
    this.open.set(name, docs.add(doc));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // `whenSynced` never settles when the database cannot be opened.
      await Promise.race([
        persistence.whenSynced,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Storage did not open')), OPEN_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      docs.delete(doc);
      doc.destroy();
      throw error;
    } finally {
      clearTimeout(timer);
    }

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== OTHER_TAB && origin !== persistence) {
        this.channel?.postMessage({ type: 'update', name, update } satisfies Message);
      }
    });
    return {
      name,
      doc,
      close: async () => {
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

  dispose(): void {
    this.channel?.close();
  }
}
