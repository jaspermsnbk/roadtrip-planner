import { InjectionToken, type Provider } from '@angular/core';
import type { FuelPriceProvider } from '@roadtrip/core';
import { notConfigured } from './not-configured';

export const FUEL_PRICE_PROVIDER = new InjectionToken<FuelPriceProvider>('FuelPriceProvider');

export function provideFuelPrices(): Provider {
  return {
    provide: FUEL_PRICE_PROVIDER,
    useFactory: () => notConfigured<FuelPriceProvider>('Fuel price', ['getPrice']),
  };
}
