import { InjectionToken, type Provider } from '@angular/core';
import type { GeocodingProvider } from '@roadtrip/core';
import { notConfigured } from './not-configured';

export const GEOCODING_PROVIDER = new InjectionToken<GeocodingProvider>('GeocodingProvider');

export function provideGeocoding(): Provider {
  return {
    provide: GEOCODING_PROVIDER,
    useFactory: () => notConfigured<GeocodingProvider>('Geocoding', ['search', 'reverse']),
  };
}
