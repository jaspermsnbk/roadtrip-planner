import { inject, InjectionToken, type Provider } from '@angular/core';
import { OverpassPoiProvider, type PoiProvider } from '@roadtrip/core';
import { RUNTIME_CONFIG } from '../config/runtime-config';
import { retryRateLimited } from './retry-rate-limited';

export const POI_PROVIDER = new InjectionToken<PoiProvider>('PoiProvider');

export function providePois(): Provider {
  return {
    provide: POI_PROVIDER,
    useFactory: () =>
      new OverpassPoiProvider({
        baseUrl: inject(RUNTIME_CONFIG).poiUrl,
        send: retryRateLimited((url, init) => fetch(url, init)),
        // Longer than the query's own 25 s limit, so that the server's answer arrives.
        timeoutMs: 40_000,
      }),
  };
}
