import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { formatDuration } from '../route-builder/format';
import { TripStore } from '../trips/trip-store';
import { StopLinks } from './stop-links';
import { StopNotes } from './stop-notes';
import { dropBackups, takeBackup } from './unload-backup';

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

  constructor() {
    // Here rather than in the panel, which is closed after a reload.
    // Once per trip: later runs would take back the backup that this page has just made.
    let recovered: string | undefined;
    effect(() => {
      const tripId = this.tripId();
      const stop = this.stop();
      if (!tripId || !stop || tripId === recovered) return;
      recovered = tripId;
      untracked(() => {
        const trip = this.store.trip()!;
        dropBackups(
          this.store.trips().map(({ id }) => id),
          trip,
        );
        const edit = takeBackup(trip, stop);
        if (edit) this.store.updateStop(stop.id, edit);
      });
    });
  }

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
