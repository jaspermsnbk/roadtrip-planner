import { Component, DOCUMENT, effect, inject, input, signal } from '@angular/core';
import {
  ControlComponent,
  MapComponent,
  NavigationControlDirective,
} from '@maplibre/ngx-maplibre-gl';
import type { Stop } from '@roadtrip/core';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { RUNTIME_CONFIG } from '../../config/runtime-config';
import { MAP_ATTRIBUTION } from '../../map/attribution';
import { loadMapStyles } from '../../map/map-styles';
import { ShareMapLayers } from './share-map-layers';

/** The share page's own map, framing the stops of the shared trip. */
@Component({
  selector: 'app-share-map',
  imports: [ControlComponent, MapComponent, NavigationControlDirective, ShareMapLayers],
  host: {
    class: 'relative block',
    role: 'region',
    'aria-label': 'Map of stops',
    '[attr.data-map-state]': 'state()',
  },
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
        <app-share-map-layers [stops]="stops()" />
      </mgl-map>
    }
    @if (state() === 'error') {
      <p role="alert" class="bg-surface-0 absolute top-2 left-2 rounded p-2 text-sm">
        The map could not be loaded.
      </p>
    }
  `,
})
export class ShareMap {
  readonly stops = input.required<readonly Stop[]>();

  protected readonly styleUrl = inject(RUNTIME_CONFIG).mapStyleUrl;
  protected readonly attribution = MAP_ATTRIBUTION;
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly stylesReady = signal(false);
  private readonly map = signal<MapLibreMap | null>(null);

  constructor() {
    void loadMapStyles(inject(DOCUMENT)).then(() => this.stylesReady.set(true));
    effect(() => {
      const map = this.map();
      const points = this.stops().map(({ location }) => location);
      if (!map || !points.length) return;
      const lngs = points.map(({ lng }) => lng);
      const lats = points.map(({ lat }) => lat);
      map.fitBounds(
        [
          [Math.min(...lngs), Math.min(...lats)],
          [Math.max(...lngs), Math.max(...lats)],
        ],
        // More on the right, so that no marker ends up under the map controls.
        { padding: { top: 40, bottom: 40, left: 40, right: 72 }, maxZoom: 10, animate: false },
      );
    });
  }

  protected onLoad(map: MapLibreMap): void {
    this.state.set('ready');
    this.map.set(map);
  }

  /** Later errors (a missing tile, say) leave a working map alone. */
  protected onError(): void {
    this.state.update((state) => (state === 'loading' ? 'error' : state));
  }
}
