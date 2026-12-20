import { InjectionToken, type Provider } from '@angular/core';
import { PerMileTollProvider, type TollProvider } from '@roadtrip/core';

export const TOLL_PROVIDER = new InjectionToken<TollProvider>('TollProvider');

export function provideTolls(): Provider {
  return {
    provide: TOLL_PROVIDER,
    useFactory: (): TollProvider => new PerMileTollProvider(),
  };
}
