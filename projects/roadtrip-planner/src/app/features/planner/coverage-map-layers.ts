import { Component, computed, input } from '@angular/core';
import { GeoJSONSourceComponent, LayerComponent } from '@maplibre/ngx-maplibre-gl';
import type { Coverage } from '../../map/coverage';

/**
 * Planner slot: a dashed outline of the area routing covers. A dark line over a light one shows on
 * light and dark styles alike. No handlers, so a click on it still adds a stop. `TripMap` explains
 * it in text.
 */
@Component({
  selector: 'app-coverage-map-layers',
  imports: [GeoJSONSourceComponent, LayerComponent],
  template: `
    <mgl-geojson-source id="coverage" [data]="data()" />
    <mgl-layer id="coverage-casing" type="line" source="coverage" [paint]="casing" />
    <mgl-layer id="coverage-line" type="line" source="coverage" [paint]="line" />
  `,
})
export class CoverageMapLayers {
  /** Null while loading, and if there is no outline to show. */
  readonly coverage = input.required<Coverage | null>();

  protected readonly data = computed<GeoJSON.FeatureCollection>(
    () => this.coverage() ?? { type: 'FeatureCollection', features: [] },
  );
  protected readonly casing = { 'line-color': '#ffffff', 'line-width': 5 };
  protected readonly line = {
    'line-color': '#334155',
    'line-width': 2,
    'line-dasharray': [3, 2],
  };
}
