import { Component, DOCUMENT, DestroyRef, inject, signal } from '@angular/core';
import {
  ControlComponent,
  MapComponent,
  NavigationControlDirective,
} from '@maplibre/ngx-maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { RUNTIME_CONFIG } from '../../config/runtime-config';
import { MAP_ATTRIBUTION } from '../../map/attribution';
import { MapContext } from '../../map/map-context';
import { loadMapStyles } from '../../map/map-styles';
import { DiscoveryMapLayers } from '../discovery/discovery-map-layers';
import { OvernightMapLayers } from '../daily-legs/overnight-map-layers';
import { RouteMapLayers } from '../route-builder/route-map-layers';

@Component({
  selector: 'app-trip-map',
  imports: [
    ControlComponent,
    DiscoveryMapLayers,
    MapComponent,
    NavigationControlDirective,
    OvernightMapLayers,
    RouteMapLayers,
  ],
  host: { class: 'relative block', '[attr.data-map-state]': 'state()' },
  template: `
    @if (stylesReady()) {
      <mgl-map
        class="absolute inset-0"
        [mapStyle]="styleUrl"
        [center]="[-98.5, 39.8]"
        [zoom]="3"
        [attributionControl]="attribution"
        (mapLoad)="onLoad($event)"
        (mapError)="onError()"
      >
        <mgl-control mglNavigation position="top-right" />
        <app-route-map-layers />
        <app-overnight-map-layers />
        <app-discovery-map-layers />
      </mgl-map>
    }
    @if (state() === 'error') {
      <p role="alert" class="bg-surface-0 absolute top-2 left-2 rounded p-2 text-sm">
        The map could not be loaded.
      </p>
    }
  `,
})
export class TripMap {
  private readonly context = inject(MapContext);

  protected readonly styleUrl = inject(RUNTIME_CONFIG).mapStyleUrl;
  protected readonly attribution = MAP_ATTRIBUTION;
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');

  protected readonly stylesReady = signal(false);

  constructor() {
    void loadMapStyles(inject(DOCUMENT)).then(() => this.stylesReady.set(true));
    inject(DestroyRef).onDestroy(() => this.context.set(null));
  }

  protected onLoad(map: MapLibreMap): void {
    this.state.set('ready');
    this.context.set(map);
  }

  /** Later errors (a missing tile, say) leave a working map alone. */
  protected onError(): void {
    this.state.update((state) => (state === 'loading' ? 'error' : state));
  }
}
