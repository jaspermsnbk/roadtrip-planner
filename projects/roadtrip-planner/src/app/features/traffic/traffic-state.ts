import { computed, inject, resource, Service } from '@angular/core';
import { scheduledDrives, type TrafficEstimate } from '@roadtrip/core';
import { delay } from '../../providers/delay';
import { TRAFFIC_PROVIDER, TrafficKey } from '../../providers/traffic.provider';
import { ScheduleState } from '../daily-legs/schedule-state';
import { RouteState } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';

/** Waited before asking TomTom, so that a run of edits costs one round of requests. */
export const TRAFFIC_DEBOUNCE_MS = 1000;

export interface TypicalTraffic {
  readonly estimate: TrafficEstimate;
  /** Adjusted driving, by `Day.number`. */
  readonly daySeconds: ReadonlyMap<number, number>;
  /** False for the offline guess. */
  readonly fromTomTom: boolean;
}

/** The open trip's days adjusted for typical traffic at their departure times. */
@Service()
export class TrafficState {
  private readonly store = inject(TripStore);
  private readonly route = inject(RouteState);
  private readonly schedule = inject(ScheduleState);
  private readonly provider = inject(TRAFFIC_PROVIDER);
  private readonly key = inject(TrafficKey).key;

  /** What to ask about; changes only when the answer could. */
  private readonly request = computed(
    () => {
      const trip = this.store.trip();
      const route = this.route.route();
      const schedule = this.schedule.schedule();
      if (!trip || !route || !schedule || this.schedule.stale()) return undefined;
      const drives = scheduledDrives(schedule, route.legs, trip.settings.departureDate);
      const id = JSON.stringify([
        this.key(),
        drives.map(({ day, leg, departure }) => [
          day,
          Math.round(leg.durationSeconds),
          leg.geometry[0],
          leg.geometry.at(-1),
          Math.round(leg.distanceMeters),
          departure,
        ]),
      ]);
      return { id, drives, ask: !!this.key() };
    },
    { equal: (a, b) => a?.id === b?.id },
  );

  private readonly answer = resource({
    params: () => this.request(),
    loader: async ({ params: { drives, ask }, abortSignal }): Promise<TypicalTraffic> => {
      if (ask) await delay(TRAFFIC_DEBOUNCE_MS, abortSignal);
      const estimate = await this.provider.adjust(
        {
          legs: drives.map(({ leg }) => leg),
          departures: drives.map(({ departure }) => departure),
        },
        { signal: abortSignal },
      );
      const daySeconds = new Map<number, number>();
      drives.forEach(({ day }, i) => {
        daySeconds.set(day, (daySeconds.get(day) ?? 0) + estimate.legDurationsSeconds[i]);
      });
      return { estimate, daySeconds, fromTomTom: ask && !estimate.fallback };
    },
  });

  /** Null until the figures for the days as they now are have arrived. */
  readonly traffic = computed(() => (this.answer.hasValue() ? this.answer.value() : null));
  /** False for the offline guess. */
  readonly fromTomTom = computed(() => !!this.traffic()?.fromTomTom);
}
