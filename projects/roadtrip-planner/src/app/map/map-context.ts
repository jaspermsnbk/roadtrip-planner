import { Service, signal } from '@angular/core';
import type { Map as MapLibreMap } from 'maplibre-gl';

/** The planner's map, shared with panels and layers. Provided by `PlannerPage`. */
@Service({ autoProvided: false })
export class MapContext {
  private readonly current = signal<MapLibreMap | null>(null);
  /** Null until the style has loaded and after the map is destroyed. */
  readonly map = this.current.asReadonly();

  set(map: MapLibreMap | null): void {
    this.current.set(map);
  }
}
