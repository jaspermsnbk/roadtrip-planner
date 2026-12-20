import { Component, computed, effect, inject, untracked } from '@angular/core';
import { GeoJSONSourceComponent, LayerComponent } from '@maplibre/ngx-maplibre-gl';
import type { MapLayerMouseEvent } from 'maplibre-gl';
import { MapContext } from '../../map/map-context';
import { DiscoveryState } from './discovery-state';

/** Planner slot: a dot per place found. The result list is the keyboard alternative. */
@Component({
  selector: 'app-discovery-map-layers',
  imports: [GeoJSONSourceComponent, LayerComponent],
  template: `
    <mgl-geojson-source id="discovery" [data]="points()" />
    <mgl-layer
      id="discovery-points"
      type="circle"
      source="discovery"
      [paint]="paint"
      (layerClick)="pick($event)"
      (layerMouseEnter)="cursor('pointer')"
      (layerMouseLeave)="cursor('')"
    />
  `,
})
export class DiscoveryMapLayers {
  private readonly context = inject(MapContext);
  private readonly state = inject(DiscoveryState);

  protected readonly paint = {
    'circle-radius': ['case', ['get', 'selected'], 11, 8] as ['case', ['get', string], 11, 8],
    'circle-color': ['case', ['get', 'selected'], '#0f172a', '#b45309'] as [
      'case',
      ['get', string],
      string,
      string,
    ],
    'circle-stroke-color': '#ffffff',
    'circle-stroke-width': 2,
  };

  protected readonly points = computed<GeoJSON.FeatureCollection>(() => ({
    type: 'FeatureCollection',
    features: this.state.results().map(({ poi }) => ({
      type: 'Feature',
      properties: { id: poi.id, selected: poi.id === this.state.selectedId() },
      geometry: { type: 'Point', coordinates: [poi.location.lng, poi.location.lat] },
    })),
  }));

  constructor() {
    // A place chosen in the list is shown if it is out of sight.
    effect(() => {
      const map = this.context.map();
      const id = this.state.selectedId();
      const found = untracked(this.state.results).find(({ poi }) => poi.id === id);
      if (!map || !found) return;
      const { lng, lat } = found.poi.location;
      if (!map.getBounds().contains([lng, lat])) map.panTo([lng, lat]);
    });
  }

  protected pick(event: MapLayerMouseEvent): void {
    // Claims the click, so that no stop is added under the dot.
    event.preventDefault();
    const id: unknown = event.features?.[0]?.properties['id'];
    if (typeof id === 'string') this.state.selectedId.set(id);
  }

  protected cursor(value: string): void {
    const map = this.context.map();
    if (map) map.getCanvas().style.cursor = value;
  }
}
