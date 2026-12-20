import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { UrlSerializer, provideRouter, withComponentInputBinding } from '@angular/router';
import { provideMaplibreWorker } from '@maplibre/ngx-maplibre-gl/config';
import { routes } from './app.routes';
import { RUNTIME_CONFIG, type RuntimeConfig } from './config/runtime-config';
import { provideFuelPrices } from './providers/fuel-price.provider';
import { provideGeocoding } from './providers/geocoding.provider';
import { providePois } from './providers/poi.provider';
import { provideRouting } from './providers/routing.provider';
import { provideTolls } from './providers/toll.provider';
import { provideTraffic } from './providers/traffic.provider';
import { provideTheme } from './theme/theme';
import { TolerantUrlSerializer } from './url-serializer';

export function createAppConfig(runtimeConfig: RuntimeConfig): ApplicationConfig {
  return {
    providers: [
      provideBrowserGlobalErrorListeners(),
      provideRouter(routes, withComponentInputBinding()),
      { provide: UrlSerializer, useClass: TolerantUrlSerializer },
      provideTheme(),
      provideMaplibreWorker('maplibre-gl-worker.mjs'),
      { provide: RUNTIME_CONFIG, useValue: runtimeConfig },
      provideRouting(),
      provideGeocoding(),
      providePois(),
      provideFuelPrices(),
      provideTolls(),
      provideTraffic(),
    ],
  };
}
