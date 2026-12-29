import {
  ApplicationConfig,
  isDevMode,
  inject,
  provideBrowserGlobalErrorListeners,
  provideEnvironmentInitializer,
} from '@angular/core';
import { UrlSerializer, provideRouter, withComponentInputBinding } from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import { provideMaplibreWorker } from '@maplibre/ngx-maplibre-gl/config';
import { routes } from './app.routes';
import { RUNTIME_CONFIG, type RuntimeConfig } from './config/runtime-config';
import { AccountVehicles } from './features/vehicles/account-vehicles';
import { provideFuelPrices } from './providers/fuel-price.provider';
import { provideGeocoding } from './providers/geocoding.provider';
import { providePois } from './providers/poi.provider';
import { provideRouting } from './providers/routing.provider';
import { provideTolls } from './providers/toll.provider';
import { provideTraffic } from './providers/traffic.provider';
import { keepSettings } from './pwa/keep-settings';
import { provideTheme } from './theme/theme';
import { TolerantUrlSerializer } from './url-serializer';

export function createAppConfig(runtimeConfig: RuntimeConfig): ApplicationConfig {
  return {
    providers: [
      provideBrowserGlobalErrorListeners(),
      provideRouter(routes, withComponentInputBinding()),
      { provide: UrlSerializer, useClass: TolerantUrlSerializer },
      provideTheme(),
      // The development server builds no service worker.
      provideServiceWorker('sw.js', {
        enabled: !isDevMode(),
        registrationStrategy: 'registerWhenStable:30000',
        // Or the worker it imports could come from the HTTP cache, a day stale.
        updateViaCache: 'none',
      }),
      provideMaplibreWorker('maplibre-gl-worker.mjs'),
      { provide: RUNTIME_CONFIG, useValue: runtimeConfig },
      provideEnvironmentInitializer(keepSettings),
      // Starts saving the user's vehicles to their account, and bringing them in, from the start.
      provideEnvironmentInitializer(() => void inject(AccountVehicles)),
      provideRouting(),
      provideGeocoding(),
      providePois(),
      provideFuelPrices(),
      provideTolls(),
      provideTraffic(),
    ],
  };
}
