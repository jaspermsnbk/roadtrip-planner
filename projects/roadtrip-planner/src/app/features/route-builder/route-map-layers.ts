import { Component, computed, effect, inject, untracked } from '@angular/core';
import { GeoJSONSourceComponent, LayerComponent, MarkerComponent } from '@maplibre/ngx-maplibre-gl';
import type { LngLatBoundsLike, MapMouseEvent } from 'maplibre-gl';
import { MapContext } from '../../map/map-context';
import { TripStore } from '../trips/trip-store';
import { RouteState } from './route-state';
import { StopAdder } from './stop-adder';

/** Waits this long for a second click, so that double-click zoom adds no stop. */
export const CLICK_DELAY_MS = 300;

/** Planner slot: the route line and a numbered marker per stop. Clicking the map adds a stop. */
@Component({
  selector: 'app-route-map-layers',
  imports: [GeoJSONSourceComponent, LayerComponent, MarkerComponent],
  template: `
    <mgl-geojson-source id="route" [data]="line()" />
    <mgl-layer id="route-line" type="line" source="route" [layout]="layout" [paint]="paint" />
    @for (marker of markers(); track marker.id) {
      <mgl-marker [lngLat]="marker.position">
        <button
          type="button"
          class="border-surface-0 flex size-7 cursor-pointer items-center justify-center rounded-full border-2 text-xs font-bold text-white shadow"
          [class]="marker.id === state.selectedStopId() ? 'bg-slate-900' : 'bg-primary'"
          [attr.aria-label]="'Stop ' + marker.number + ': ' + marker.name"
          [attr.aria-pressed]="marker.id === state.selectedStopId()"
          (click)="state.selectStop(marker.id)"
        >
          {{ marker.number }}
        </button>
      </mgl-marker>
    }
  `,
})
export class RouteMapLayers {
  private readonly context = inject(MapContext);
  private readonly store = inject(TripStore);
  protected readonly state = inject(RouteState);
  private readonly adder = inject(StopAdder);

  protected readonly layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
  protected readonly paint = { 'line-color': '#047857', 'line-width': 4 };

  protected readonly line = computed<GeoJSON.FeatureCollection>(() => {
    const geometry = this.state.drawnRoute()?.geometry;
    return {
      type: 'FeatureCollection',
      features: geometry
        ? [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates: geometry.map(([x, y]) => [x, y]) },
            },
          ]
        : [],
    };
  });

  protected readonly markers = computed(() =>
    (this.store.trip()?.stops ?? []).map(({ id, name, location }, index) => ({
      id,
      name,
      number: index + 1,
      position: [location.lng, location.lat] as [number, number],
    })),
  );

  /** Changes only when the trip or a stop's position does. */
  private readonly view = computed(
    () => {
      const trip = this.store.trip();
      return trip
        ? { tripId: trip.id, points: trip.stops.map((stop) => stop.location) }
        : undefined;
    },
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );

  constructor() {
    this.addStopsOnClick();
    this.keepStopsInView();
  }

  private addStopsOnClick(): void {
    effect((onCleanup) => {
      const map = this.context.map();
      if (!map) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const click = ({ lngLat, originalEvent }: MapMouseEvent) => {
        clearTimeout(timer);
        const onMarker = (originalEvent.target as Element).closest?.('.maplibregl-marker');
        if (onMarker || originalEvent.detail > 1) return;
        timer = setTimeout(() => void this.adder.addAt(lngLat), CLICK_DELAY_MS);
      };
      const cancel = () => clearTimeout(timer);
      map.on('click', click);
      map.on('dblclick', cancel);
      onCleanup(() => {
        cancel();
        map.off('click', click);
        map.off('dblclick', cancel);
      });
    });
  }

  /** Frames a newly opened trip, and follows stops added or selected out of sight. */
  private keepStopsInView(): void {
    let shownTrip: string | undefined;
    effect(() => {
      const map = this.context.map();
      const view = this.view();
      if (!map || !view) return;
      const opened = view.tripId !== shownTrip;
      shownTrip = view.tripId;
      const { points } = view;
      if (!points.length) return;
      const bounds = map.getBounds();
      if (!opened && points.every(({ lng, lat }) => bounds.contains([lng, lat]))) return;
      const lngs = points.map(({ lng }) => lng);
      const lats = points.map(({ lat }) => lat);
      const box: LngLatBoundsLike = [
        [Math.min(...lngs), Math.min(...lats)],
        [Math.max(...lngs), Math.max(...lats)],
      ];
      // More on the right, so that no marker ends up under the map controls.
      const padding = { top: 40, bottom: 40, left: 40, right: 72 };
      map.fitBounds(box, { padding, maxZoom: 10 });
    });
    effect(() => {
      const map = this.context.map();
      const id = this.state.selectedStopId();
      const location = untracked(this.state.selectedStop)?.location;
      // Panning would cut short a fit that is under way.
      if (!map || !id || !location || map.isMoving()) return;
      if (!map.getBounds().contains([location.lng, location.lat])) {
        map.panTo([location.lng, location.lat]);
      }
    });
  }
}
