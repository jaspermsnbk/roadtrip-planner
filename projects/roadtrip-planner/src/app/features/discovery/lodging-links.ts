import { Component, computed, inject } from '@angular/core';
import { TripStore } from '../trips/trip-store';

/** Lodging is only a link out: no booking and no prices. */
@Component({
  selector: 'app-lodging-links',
  template: `
    @if (links().length) {
      <details class="text-sm">
        <summary class="min-h-6 cursor-pointer font-medium">Find lodging near a stop</summary>
        <p class="text-muted-color text-xs">Opens Google Maps in a new tab.</p>
        <ul class="mt-1">
          @for (link of links(); track link.id) {
            <li>
              <a
                class="text-primary inline-block min-h-6 wrap-anywhere underline"
                target="_blank"
                rel="noopener noreferrer"
                [href]="link.url"
                >Lodging near {{ link.name }}</a
              >
            </li>
          }
        </ul>
      </details>
    }
  `,
})
export class LodgingLinks {
  private readonly store = inject(TripStore);

  protected readonly links = computed(() =>
    (this.store.trip()?.stops ?? []).map(({ id, name, location: { lat, lng } }) => {
      const query = new URLSearchParams({ api: '1', query: `hotels near ${lat},${lng}` });
      return { id, name, url: `https://www.google.com/maps/search/?${query}` };
    }),
  );
}
