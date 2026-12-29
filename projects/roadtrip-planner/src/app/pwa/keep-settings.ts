import { DOCUMENT, DestroyRef, inject } from '@angular/core';
import { RUNTIME_CONFIG } from '../config/runtime-config';

const TIMEOUT_MS = 10_000;

/**
 * Has the service worker keep the settings files as soon as it is in charge: a first visit asked
 * for them before that. Without the copies, the app would not open offline after one visit, and an
 * ended session would leave it with the defaults, not knowing of a server to sign in to.
 */
export function keepSettings(): void {
  const window = inject(DOCUMENT).defaultView!;
  const { mapStyleUrl } = inject(RUNTIME_CONFIG);
  const worker = window.navigator?.serviceWorker;
  if (!worker) return;
  const keep = () => {
    const config = new URL('config.json', window.document.baseURI).href;
    for (const url of [config, mapStyleUrl]) {
      // The service worker leaves other origins alone.
      if (new URL(url).origin !== window.location.origin) continue;
      // The answer is for the service worker; without one, the next visit tries again.
      window
        .fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
        .catch(() => undefined);
    }
  };
  worker.addEventListener('controllerchange', keep);
  inject(DestroyRef).onDestroy(() => worker.removeEventListener('controllerchange', keep));
  if (worker.controller) keep();
}
