import { DOCUMENT, Service, inject } from '@angular/core';

const LOCK = 'roadtrip:account-sync';

/**
 * Runs what reads and writes the account one task at a time: in this tab, and across tabs with the
 * Web Locks API where there is one.
 */
@Service()
export class AccountQueue {
  private readonly window = inject(DOCUMENT).defaultView!;
  private queue: Promise<unknown> = Promise.resolve();

  exclusive<T>(task: () => Promise<T>): Promise<T> {
    const locked = async (): Promise<T> => {
      const locks = this.window.navigator?.locks;
      return locks ? ((await locks.request(LOCK, task)) as T) : task();
    };
    const result = this.queue.then(locked);
    this.queue = result.catch(() => undefined);
    return result;
  }
}
