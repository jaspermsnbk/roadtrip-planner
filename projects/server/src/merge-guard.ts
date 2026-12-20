/**
 * A backstop behind `inspectUpdates`, which models what Yjs does and may miss something: a merge is
 * first tried in a worker thread, and only one that finishes in time is made by the server itself.
 */
import { Worker } from 'node:worker_threads';
import { ApiError } from './errors';

/** Far above what an accepted update takes, to allow for a small or busy machine. */
const TIME_LIMIT_MS = 3_000;
const MAX_WAITING = 20;

export class MergeGuard {
  private worker: Worker | undefined;
  private last: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  constructor(private readonly timeLimitMs = TIME_LIMIT_MS) {}

  /** Throws unless these updates can be applied in time. One at a time. */
  async check(updates: readonly Uint8Array[]): Promise<void> {
    if (this.waiting >= MAX_WAITING) {
      throw new ApiError(503, 'busy', 'The server is busy. Try again shortly.', 5);
    }
    this.waiting++;
    const turn = this.last.then(() => this.run(updates));
    this.last = turn.catch(() => undefined);
    try {
      await turn;
    } finally {
      this.waiting--;
    }
  }

  private run(updates: readonly Uint8Array[]): Promise<void> {
    const worker = (this.worker ??= this.start());
    return new Promise((resolve, reject) => {
      const finish = (error?: ApiError) => {
        clearTimeout(timer);
        worker.off('message', done);
        worker.off('exit', died);
        if (!error) return resolve();
        this.worker = undefined;
        void worker.terminate();
        reject(error);
      };
      const refused = () =>
        finish(new ApiError(422, 'invalid-trip', 'the changes take too long to merge'));
      const done = () => finish();
      // Out of memory, for one.
      const died = () => refused();
      const timer = setTimeout(refused, this.timeLimitMs);
      worker.on('message', done);
      worker.on('exit', died);
      worker.postMessage(updates);
    });
  }

  private start(): Worker {
    const worker = new Worker(new URL('./merge-worker.mjs', import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    // Waiting for work must not keep the process running.
    worker.unref();
    // `exit` follows, and is what is acted on.
    worker.on('error', (error) => console.error(error));
    // One that dies between jobs is replaced at the next.
    worker.once('exit', () => {
      if (this.worker === worker) this.worker = undefined;
    });
    return worker;
  }
}
