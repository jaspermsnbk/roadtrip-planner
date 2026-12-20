/**
 * Keeps one trip document in step with its copy on a server, by asking every few seconds and sending
 * local edits soon after they are made. No Angular and no DOM.
 */
import * as Y from 'yjs';
import { inspectUpdates, newPartOf } from './inspect-update';
import {
  fromBase64,
  toBase64,
  type Activity,
  type SyncRequest,
  type SyncResponse,
} from './protocol';
import { checkSharedDoc } from './shared-doc';

export const POLL_MS = 2_000;
export const HIDDEN_POLL_MS = 15_000;
export const PUSH_DELAY_MS = 300;
const MAX_BACKOFF_MS = 30_000;
/** Far more than a server with default limits sends. */
const MAX_ANSWER_CHARS = 8_000_000;
/** Marks changes that came from the server. */
export const FROM_SERVER = Symbol('co-editing server');

/** `gone` and `rejected` are final; after `offline` it keeps trying. */
export type SyncStatus = 'connecting' | 'synced' | 'offline' | 'gone' | 'rejected';

export interface SyncOptions {
  readonly doc: Y.Doc;
  readonly tripId: string;
  readonly name: () => string;
  readonly send: (request: SyncRequest, signal: AbortSignal) => Promise<Response>;
  readonly status: (status: SyncStatus) => void;
  readonly activity: (activity: readonly Activity[]) => void;
  /** True while nobody is looking, to ask less often. */
  readonly hidden?: () => boolean;
}

export class SyncSession {
  private serverSv: Uint8Array | null = null;
  private revision: number | undefined;
  /** There may be edits the server has not had. Also true at first: some may be from last time. */
  private dirty = true;
  private busy = false;
  private stopped = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly abort = new AbortController();

  constructor(private readonly options: SyncOptions) {}

  start(): void {
    this.options.doc.on('update', this.onUpdate);
    this.options.status('connecting');
    void this.sync();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.abort.abort();
    this.options.doc.off('update', this.onUpdate);
  }

  /** One exchange with the server, then the next is scheduled. */
  async sync(): Promise<void> {
    if (this.stopped || this.busy) return;
    this.busy = true;
    clearTimeout(this.timer);
    const delay = await this.exchange();
    this.busy = false;
    if (!this.stopped) this.schedule(delay);
  }

  private readonly onUpdate = (_: Uint8Array, origin: unknown) => {
    if (origin === FROM_SERVER) return;
    this.dirty = true;
    // While the server cannot be reached, the backoff decides.
    if (!this.busy && !this.failures) this.schedule(PUSH_DELAY_MS);
  };

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), delay);
  }

  /** Returns how long to wait before the next one. */
  private async exchange(): Promise<number> {
    const { doc, name, send, status } = this.options;
    const push = this.dirty && this.serverSv !== null;
    if (push) this.dirty = false;
    const retry = (delay?: number) => {
      if (push) this.dirty = true;
      this.failures++;
      status('offline');
      return delay ?? Math.min(POLL_MS * 2 ** this.failures, MAX_BACKOFF_MS);
    };
    try {
      const response = await send(
        {
          name: name(),
          sv: toBase64(Y.encodeStateVector(doc)),
          ...(push ? { update: toBase64(Y.encodeStateAsUpdate(doc, this.serverSv!)) } : {}),
          ...(this.revision === undefined ? {} : { revision: this.revision }),
        },
        this.abort.signal,
      );
      if (this.stopped) return 0;
      if (response.status === 200) {
        const text = await response.text();
        if (this.stopped) return 0;
        if (text.length > MAX_ANSWER_CHARS) return this.end('rejected');
        const answer = JSON.parse(text) as SyncResponse;
        if (!this.apply(fromBase64(answer.update))) return this.end('rejected');
        this.serverSv = fromBase64(answer.sv);
        this.revision = answer.revision;
        this.options.activity(readActivity(answer.activity));
      } else if (response.status === 404) {
        return this.end('gone');
      } else if ([400, 413, 422].includes(response.status)) {
        return this.end('rejected');
      } else if (response.status === 409) {
        // The server is behind what it said it had: start over and send everything it lacks.
        this.serverSv = null;
        this.revision = undefined;
        return retry();
      } else if (response.status !== 204) {
        const wait = Number(response.headers.get('Retry-After'));
        return retry(wait > 0 ? wait * 1000 : undefined);
      }
    } catch {
      return this.stopped ? 0 : retry();
    }
    this.failures = 0;
    status('synced');
    // Edits made meanwhile, or waiting for the first answer.
    if (this.dirty) return PUSH_DELAY_MS;
    return this.options.hidden?.() ? HIDDEN_POLL_MS : POLL_MS;
  }

  private end(status: SyncStatus): number {
    this.stop();
    this.options.status(status);
    return 0;
  }

  /** Applies the server's changes, unless the result would not be a valid copy of this trip. */
  private apply(update: Uint8Array): boolean {
    const { doc, tripId } = this.options;
    const trial = new Y.Doc();
    let fresh: Uint8Array;
    try {
      const state = Y.encodeStateAsUpdate(doc);
      // First: an update can be made to freeze whoever applies it.
      fresh = newPartOf(state, update);
      inspectUpdates([state, fresh]);
      Y.applyUpdate(trial, state);
      Y.applyUpdate(trial, fresh);
      checkSharedDoc(trial, tripId);
    } catch {
      return false;
    } finally {
      trial.destroy();
    }
    Y.applyUpdate(doc, fresh, FROM_SERVER);
    return true;
  }
}

function readActivity(value: unknown): Activity[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry: Partial<Activity> | null): entry is Activity =>
      [entry?.at, entry?.name, entry?.text].every((field) => typeof field === 'string'),
    )
    .slice(-50);
}
