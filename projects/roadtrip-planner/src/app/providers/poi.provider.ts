import { InjectionToken, type Provider } from '@angular/core';
import type { PoiProvider } from '@roadtrip/core';
import { notConfigured } from './not-configured';

export const POI_PROVIDER = new InjectionToken<PoiProvider>('PoiProvider');

export function providePois(): Provider {
  return { provide: POI_PROVIDER, useFactory: () => notConfigured<PoiProvider>('POI', ['search']) };
}
