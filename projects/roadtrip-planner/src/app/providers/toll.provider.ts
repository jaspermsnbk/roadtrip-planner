import { InjectionToken, type Provider } from '@angular/core';
import type { TollProvider } from '@roadtrip/core';
import { notConfigured } from './not-configured';

export const TOLL_PROVIDER = new InjectionToken<TollProvider>('TollProvider');

export function provideTolls(): Provider {
  return {
    provide: TOLL_PROVIDER,
    useFactory: () => notConfigured<TollProvider>('Toll', ['estimate']),
  };
}
