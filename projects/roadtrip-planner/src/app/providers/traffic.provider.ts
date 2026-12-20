import { InjectionToken, type Provider } from '@angular/core';
import type { TrafficProvider } from '@roadtrip/core';
import { notConfigured } from './not-configured';

export const TRAFFIC_PROVIDER = new InjectionToken<TrafficProvider>('TrafficProvider');

export function provideTraffic(): Provider {
  return {
    provide: TRAFFIC_PROVIDER,
    useFactory: () => notConfigured<TrafficProvider>('Traffic', ['adjust']),
  };
}
