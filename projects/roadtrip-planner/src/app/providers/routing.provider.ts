import { inject, InjectionToken, type Provider } from '@angular/core';
import { ValhallaRoutingProvider, type RoutingProvider } from '@roadtrip/core';
import { RUNTIME_CONFIG } from '../config/runtime-config';

export const ROUTING_PROVIDER = new InjectionToken<RoutingProvider>('RoutingProvider');

export function provideRouting(): Provider {
  return {
    provide: ROUTING_PROVIDER,
    useFactory: () =>
      new ValhallaRoutingProvider({
        baseUrl: inject(RUNTIME_CONFIG).routingUrl,
        send: (url, init) => fetch(url, init),
      }),
  };
}
