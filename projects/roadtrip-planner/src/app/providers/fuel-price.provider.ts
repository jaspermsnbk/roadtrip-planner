import { InjectionToken, type Provider } from '@angular/core';
import { RegionalFuelPriceProvider, type FuelPriceProvider } from '@roadtrip/core';

export const FUEL_PRICE_PROVIDER = new InjectionToken<FuelPriceProvider>('FuelPriceProvider');

export function provideFuelPrices(): Provider {
  return {
    provide: FUEL_PRICE_PROVIDER,
    useFactory: (): FuelPriceProvider => new RegionalFuelPriceProvider(),
  };
}
