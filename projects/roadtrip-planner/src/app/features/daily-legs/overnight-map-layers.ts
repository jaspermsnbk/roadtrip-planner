import { Component, computed, inject } from '@angular/core';
import { MarkerComponent } from '@maplibre/ngx-maplibre-gl';
import type { Marker } from 'maplibre-gl';
import { ScheduleState } from './schedule-state';

/**
 * Planner slot: a draggable bed marker per night. The Days panel's buttons are the keyboard
 * alternative.
 */
@Component({
  selector: 'app-overnight-map-layers',
  imports: [MarkerComponent],
  template: `
    @for (night of nights(); track night.day) {
      <mgl-marker
        [lngLat]="night.position"
        [offset]="night.offset"
        [draggable]="!state.stale()"
        (markerDragEnd)="dropped(night, $event)"
      >
        <span
          role="img"
          class="border-surface-0 flex h-6 min-w-10 cursor-move items-center justify-center gap-0.5 rounded border-2 px-1 text-xs font-bold text-white shadow"
          [class]="night.chosen ? 'bg-indigo-800' : 'bg-amber-800'"
          [attr.aria-label]="night.label"
          [title]="night.label"
        >
          <span aria-hidden="true">☾ {{ night.day }}</span>
        </span>
      </mgl-marker>
    }
  `,
})
export class OvernightMapLayers {
  protected readonly state = inject(ScheduleState);

  protected readonly nights = computed(() =>
    (this.state.schedule()?.days ?? []).flatMap(({ number, night }) =>
      night
        ? [
            {
              day: number,
              chosen: night.chosen,
              label: `${night.chosen ? 'Overnight' : 'Suggested overnight'} after day ${number}`,
              position: [night.location.lng, night.location.lat] as [number, number],
              // Above the numbered marker of a stop slept at.
              offset: [0, night.stopId ? -28 : 0] as [number, number],
            },
          ]
        : [],
    ),
  );

  protected dropped(night: { day: number; position: [number, number] }, marker: Marker): void {
    const to = marker.getLngLat();
    // Back where the data says, which moves again if the night does.
    marker.setLngLat(night.position);
    this.state.drop(night.day, to);
  }
}
