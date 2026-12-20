import { inject, InjectionToken, type Provider } from '@angular/core';
import { PhotonGeocodingProvider, type GeocodingProvider } from '@roadtrip/core';
import { RUNTIME_CONFIG } from '../config/runtime-config';
import { retryRateLimited } from './retry-rate-limited';

export const GEOCODING_PROVIDER = new InjectionToken<GeocodingProvider>('GeocodingProvider');

export function provideGeocoding(): Provider {
  return {
    provide: GEOCODING_PROVIDER,
    useFactory: () =>
      new PhotonGeocodingProvider({
        baseUrl: inject(RUNTIME_CONFIG).geocodingUrl,
        send: retryRateLimited((url, init) => fetch(url, init)),
      }),
  };
}
