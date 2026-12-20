import { Component, computed, input } from '@angular/core';
import { MarkerComponent } from '@maplibre/ngx-maplibre-gl';
import type { Stop } from '@roadtrip/core';

/** A numbered marker per stop. The stop list is their text equivalent. */
@Component({
  selector: 'app-share-map-layers',
  imports: [MarkerComponent],
  template: `
    @for (marker of markers(); track marker.id) {
      <mgl-marker [lngLat]="marker.position">
        <span
          role="img"
          class="border-surface-0 bg-primary flex size-7 items-center justify-center rounded-full border-2 text-xs font-bold text-white shadow"
          [attr.aria-label]="'Stop ' + marker.number + ': ' + marker.name"
        >
          {{ marker.number }}
        </span>
      </mgl-marker>
    }
  `,
})
export class ShareMapLayers {
  readonly stops = input.required<readonly Stop[]>();

  protected readonly markers = computed(() =>
    this.stops().map(({ id, name, location }, index) => ({
      id,
      name,
      number: index + 1,
      position: [location.lng, location.lat] as [number, number],
    })),
  );
}
