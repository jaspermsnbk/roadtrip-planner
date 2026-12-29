import { DOCUMENT, inject, InjectionToken, Service, signal } from '@angular/core';
import {
  FallbackTrafficProvider,
  RuleOfThumbTrafficProvider,
  TomTomTrafficProvider,
  type TrafficProvider,
} from '@roadtrip/core';

const KEY_STORAGE = 'roadtrip.tomtomKey';

/**
 * The user's own TomTom API key, kept in `localStorage` and nowhere else: it is not part of a trip,
 * so links, files, co-editing and account trips cannot carry it.
 */
@Service()
export class TrafficKey {
  private readonly view = inject(DOCUMENT).defaultView;
  private readonly current = signal(this.read());
  /** '' while there is none. */
  readonly key = this.current.asReadonly();

  constructor() {
    // Saved or removed in another tab.
    this.view?.addEventListener('storage', () => this.current.set(this.read()));
  }

  /** '' removes it. Returns false if this browser would not store it: it then lasts until reload. */
  save(key: string): boolean {
    this.current.set(key.trim());
    try {
      if (this.current()) this.view!.localStorage.setItem(KEY_STORAGE, this.current());
      else this.view!.localStorage.removeItem(KEY_STORAGE);
      return true;
    } catch {
      return false;
    }
  }

  private read(): string {
    try {
      return this.view?.localStorage.getItem(KEY_STORAGE) ?? '';
    } catch {
      return '';
    }
  }
}

/** TomTom with the user's key when one is saved; otherwise, or when it fails, the offline guess. */
export const TRAFFIC_PROVIDER = new InjectionToken<TrafficProvider>('TrafficProvider', {
  providedIn: 'root',
  factory: () => {
    const traffic = inject(TrafficKey);
    return new FallbackTrafficProvider(() => {
      const apiKey = traffic.key();
      return apiKey
        ? new TomTomTrafficProvider({
            apiKey,
            // Its terms allow no cache beyond what the response's headers say.
            send: (url, init) => fetch(url, { ...init, cache: 'no-store' }),
          })
        : null;
    }, new RuleOfThumbTrafficProvider());
  },
});
