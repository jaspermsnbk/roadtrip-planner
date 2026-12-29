/**
 * A backstop behind `inspectUpdates`, which models what Yjs does and may miss something: a merge is
 * first tried in a worker thread, and only one that finishes in time is made by the server itself.
 */
import { Worker } from 'node:worker_threads';
import { ApiError } from './errors';

/** Far above what an accepted update takes, to allow for a small or busy machine. */
const TIME_LIMIT_MS = 3_000;
/** For a new thread to load Yjs, apart from the time a merge may take. */
const START_LIMIT_MS = 10_000;
const MAX_WAITING = 20;
/**
 * So that one address cannot fill the queue. Each open editor has one request at a time, so this is
 * how many at one address can push at the same moment.
 */
const MAX_WAITING_PER_CLIENT = 8;
const WORKER = new URL('./merge-worker.mjs', import.meta.url);

/** Throws unless these updates can be applied in time. */
export type Trial = (updates: readonly Uint8Array[]) => Promise<void>;

interface Thread {
  readonly worker: Worker;
  readonly ready: Promise<void>;
  outOfMemory: boolean;
}

/** The server's fault, not the update's: clients keep it and try again. */
const unavailable = () =>
  new ApiError(503, 'unavailable', 'The server cannot merge changes right now.', 10);

export class MergeGuard {
  private thread: Thread | undefined;
  private last: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private readonly waitingBy = new Map<string, number>();

  constructor(
    private readonly timeLimitMs = TIME_LIMIT_MS,
    private readonly script = WORKER,
  ) {}

  /** Rejects if the worker cannot run, so that a broken install shows at once. */
  async start(): Promise<void> {
    await this.turn('', (trial) => trial([]));
  }

  /**
   * Runs `work` once those before it are done, so that what it reads stays current until it writes,
   * as long as every write of it is made in a turn.
   */
  async turn<T>(client: string, work: (trial: Trial) => Promise<T>): Promise<T> {
    const own = this.waitingBy.get(client) ?? 0;
    if (own >= MAX_WAITING_PER_CLIENT) {
      throw new ApiError(429, 'busy', 'Too many changes at once. Try again shortly.', 2);
    }
    if (this.waiting >= MAX_WAITING) {
      throw new ApiError(503, 'busy', 'The server is busy. Try again shortly.', 5);
    }
    this.waiting++;
    this.waitingBy.set(client, own + 1);
    const turn = this.last.then(() => work((updates) => this.run(updates)));
    this.last = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      this.waiting--;
      const left = this.waitingBy.get(client)! - 1;
      if (left) this.waitingBy.set(client, left);
      else this.waitingBy.delete(client);
    }
  }

  private async run(updates: readonly Uint8Array[]): Promise<void> {
    const thread = (this.thread ??= this.spawn());
    try {
      await thread.ready;
    } catch (error) {
      this.drop(thread);
      console.error('The merge worker did not start.', error);
      throw unavailable();
    }
    const { worker } = thread;
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: ApiError) => {
        clearTimeout(timer);
        worker.off('message', done);
        worker.off('exit', died);
        if (!error) return resolve();
        this.drop(thread);
        reject(error);
      };
      const tooSlow = () => new ApiError(422, 'invalid-trip', 'the changes take too long to merge');
      const done = () => finish();
      // Out of memory is the update's doing, like too much time; any other death is not.
      const died = () => finish(thread.outOfMemory ? tooSlow() : unavailable());
      const timer = setTimeout(() => finish(tooSlow()), this.timeLimitMs);
      worker.on('message', done);
      worker.on('exit', died);
      worker.postMessage(updates);
    });
  }

  private drop(thread: Thread): void {
    if (this.thread === thread) this.thread = undefined;
    void thread.worker.terminate();
  }

  private spawn(): Thread {
    const worker = new Worker(this.script, {
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    // Waiting for work must not keep the process running.
    worker.unref();
    const ready = new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        worker.off('message', started);
        worker.off('error', finish);
        worker.off('exit', exited);
        if (error) reject(error);
        else resolve();
      };
      const started = () => finish();
      const exited = () => finish(new Error('The merge worker stopped while starting.'));
      const timer = setTimeout(
        () => finish(new Error('The merge worker took too long to start.')),
        START_LIMIT_MS,
      );
      worker.on('message', started);
      worker.on('error', finish);
      worker.on('exit', exited);
    });
    const thread: Thread = { worker, ready, outOfMemory: false };
    // `exit` follows, and is what is acted on.
    worker.on('error', (error: NodeJS.ErrnoException) => {
      thread.outOfMemory = error.code === 'ERR_WORKER_OUT_OF_MEMORY';
      console.error(error);
    });
    // One that dies between jobs is replaced at the next.
    worker.once('exit', () => {
      if (this.thread === thread) this.thread = undefined;
    });
    return thread;
  }
}
