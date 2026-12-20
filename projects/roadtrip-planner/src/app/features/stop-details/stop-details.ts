import { Component, computed, inject, input, signal } from '@angular/core';
import { formatDuration } from '../route-builder/format';
import { TripStore } from '../trips/trip-store';
import { StopLinks } from './stop-links';
import { StopNotes } from './stop-notes';

/** Slot owned by T06. T04 renders one inside each stop-list item. */
@Component({
  selector: 'app-stop-details',
  imports: [StopLinks, StopNotes],
  host: { class: 'block' },
  template: `
    @if (stop(); as stop) {
      <div class="flex flex-wrap items-center gap-x-2">
        <button
          type="button"
          class="toggle text-primary min-h-8 text-xs font-medium underline"
          [attr.aria-expanded]="open()"
          (click)="open.set(!open())"
        >
          Details<span class="sr-only"> for {{ stop.name }}</span>
        </button>
        <span class="summary text-muted-color text-xs">{{ summary() }}</span>
      </div>
      @if (open()) {
        <!-- Rebuilt for another trip, even one with the same stop ids: no typing carries over. -->
        @for (id of [tripId()]; track id) {
          <div class="flex flex-col gap-3 pt-1 pr-2 pb-2">
            <app-stop-notes [stop]="stop" />
            <app-stop-links [stop]="stop" />
          </div>
        }
      }
    }
  `,
})
export class StopDetails {
  private readonly store = inject(TripStore);

  readonly stopId = input.required<string>();

  protected readonly stop = computed(() =>
    this.store.trip()?.stops.find((stop) => stop.id === this.stopId()),
  );
  protected readonly tripId = computed(() => this.store.trip()?.id);
  protected readonly open = signal(false);

  protected readonly summary = computed(() => {
    const stop = this.stop();
    if (!stop) return '';
    const { visitMinutes, links, note } = stop;
    return [
      visitMinutes && `Visit ${formatDuration(visitMinutes * 60)}`,
      links.length && `${links.length} ${links.length === 1 ? 'link' : 'links'}`,
      note && 'Note',
    ]
      .filter(Boolean)
      .join(' · ');
  });
}
