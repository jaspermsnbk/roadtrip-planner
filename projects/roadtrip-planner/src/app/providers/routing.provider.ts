import { InjectionToken, type Provider } from '@angular/core';
import type { RoutingProvider } from '@roadtrip/core';
import { notConfigured } from './not-configured';

export const ROUTING_PROVIDER = new InjectionToken<RoutingProvider>('RoutingProvider');

export function provideRouting(): Provider {
  return {
    provide: ROUTING_PROVIDER,
    useFactory: () => notConfigured<RoutingProvider>('Routing', ['route', 'matrix']),
  };
}
