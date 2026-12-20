import { Component, computed, inject, input } from '@angular/core';
import { Toggle } from '../../ui/toggle';
import { TripStore } from '../trips/trip-store';
import { formatClock } from './format';
import { ScheduleState } from './schedule-state';

/** Stop-list slot: when the stop is reached, where days break, and whether to sleep here. */
@Component({
  selector: 'app-stop-schedule',
  imports: [Toggle],
  host: { class: 'block text-xs' },
  template: `
    @for (line of times(); track $index) {
      <p class="text-muted-color">{{ line }}</p>
    }
    @if (canSleep()) {
      <app-toggle
        [label]="'Stay overnight at ' + stop()!.name"
        [checked]="stop()!.overnight"
        (checkedChange)="setOvernight($event)"
      />
    }
    @if (idleLodging()) {
      <p class="font-medium text-amber-800">Has a lodging cost, but no night is spent here.</p>
    }
    @for (line of breaks(); track $index) {
      <p class="border-primary mt-1 border-t-2 border-dashed pt-1 font-semibold">{{ line }}</p>
    }
  `,
})
export class StopSchedule {
  private readonly store = inject(TripStore);
  private readonly state = inject(ScheduleState);

  readonly stopId = input.required<string>();

  private readonly index = computed(
    () => this.store.trip()?.stops.findIndex(({ id }) => id === this.stopId()) ?? -1,
  );
  protected readonly stop = computed(() => this.store.trip()?.stops[this.index()]);

  /** Not the start, nor the end of a one-way trip. */
  protected readonly canSleep = computed(() => {
    const trip = this.store.trip();
    const index = this.index();
    return !!trip && index > 0 && (trip.settings.roundTrip || index < trip.stops.length - 1);
  });

  private readonly days = computed(() => this.state.byStop().get(this.stopId()));

  /** Left behind, say, by a night that moved elsewhere. */
  protected readonly idleLodging = computed(() => {
    const stop = this.stop();
    const days = this.days();
    return (
      this.canSleep() &&
      !!days &&
      !stop!.overnight &&
      stop!.costs.some(({ category }) => category === 'lodging') &&
      !days.visits.some(({ day }) => day.night?.stopId === stop!.id)
    );
  });

  protected readonly times = computed(() =>
    (this.days()?.visits ?? []).map(({ day, visit }) => {
      const { arrivalMinutes, departureMinutes, stopIndex } = visit;
      const at = (minutes: number) => formatClock(minutes, day.dayOffset);
      if (arrivalMinutes === null) return `Day ${day.number}: leave ${at(departureMinutes!)}`;
      const arrive = `Day ${day.number}: ${stopIndex ? 'arrive' : 'back at start'} ${at(arrivalMinutes)}`;
      // After a night here, the leaving time is the next day's start, not the end of the visit.
      return departureMinutes === null ||
        departureMinutes === arrivalMinutes ||
        day.night?.stopId === visit.stopId
        ? arrive
        : `${arrive}, leave ${at(departureMinutes)}`;
    }),
  );

  protected readonly breaks = computed(() => {
    const days = this.days();
    if (!days) return [];
    const here = days.visits
      .filter(({ day }) => day.night?.stopId === this.stopId())
      .map(({ day }) =>
        day.night!.chosen
          ? `End of day ${day.number}`
          : `End of day ${day.number}: ${day.night!.longVisit ? 'long visit' : 'daily driving limit'}`,
      );
    const after = days.nightsAfter.map(
      (day) => `End of day ${day.number} on the way to the next stop`,
    );
    return [...here, ...after];
  });

  protected setOvernight(overnight: boolean): void {
    this.store.updateStop(this.stopId(), { overnight });
  }
}
