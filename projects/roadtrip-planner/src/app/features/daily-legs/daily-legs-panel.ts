import {
  afterRenderEffect,
  Component,
  computed,
  DOCUMENT,
  ElementRef,
  inject,
} from '@angular/core';
import { OVERNIGHT_GRACE_SECONDS, type Day } from '@roadtrip/core';
import { Panel } from '../../ui/panel';
import { formatDistance, formatDuration } from '../route-builder/format';
import { RouteState } from '../route-builder/route-state';
import { TrafficSettings } from '../traffic/traffic-settings';
import { TrafficState } from '../traffic/traffic-state';
import { TripStore } from '../trips/trip-store';
import { DaySettings } from './day-settings';
import { formatClock, formatDate } from './format';
import { ScheduleState } from './schedule-state';

/** Planner slot: the trip day by day, with each night's controls. */
@Component({
  selector: 'app-daily-legs-panel',
  imports: [DaySettings, Panel, TrafficSettings],
  host: { '(focusin)': 'focused($event)' },
  template: `
    <app-panel heading="Days">
      @if (store.trip()) {
        <div class="flex flex-col gap-3">
          <app-day-settings />
          @if (days().length) {
            <ol aria-label="Days" class="flex flex-col gap-3">
              @for (day of days(); track day.number) {
                <li class="text-sm" [attr.data-day]="day.number">
                  <h3 class="font-semibold">{{ day.title }}</h3>
                  <p>{{ day.totals }}</p>
                  <p>{{ day.times }}</p>
                  @if (day.traffic) {
                    <p>{{ day.traffic }}</p>
                  }
                  @if (day.over) {
                    <p class="font-medium text-amber-800">{{ day.over }}</p>
                  }
                  @if (day.night; as night) {
                    <p class="text-muted-color">{{ night.text }}</p>
                    @if (night.longVisit) {
                      <p class="text-muted-color" [id]="'long-visit-' + day.number">
                        It cannot move later: the visit here runs into the next day.
                      </p>
                    }
                    <div class="mt-1 flex flex-wrap gap-2">
                      <button
                        type="button"
                        class="earlier border-surface min-h-8 rounded border px-2 aria-disabled:opacity-40"
                        [attr.aria-label]="'Day ' + day.number + ' overnight 30 min earlier'"
                        [attr.aria-disabled]="!night.earlier"
                        (click)="state.shift(day.number, -1)"
                      >
                        30 min earlier
                      </button>
                      <button
                        type="button"
                        class="later border-surface min-h-8 rounded border px-2 aria-disabled:opacity-40"
                        [attr.aria-label]="'Day ' + day.number + ' overnight 30 min later'"
                        [attr.aria-disabled]="!night.later"
                        [attr.aria-describedby]="
                          night.longVisit ? 'long-visit-' + day.number : null
                        "
                        (click)="state.shift(day.number, 1)"
                      >
                        30 min later
                      </button>
                      @if (!night.chosen) {
                        <button
                          type="button"
                          class="border-surface min-h-8 rounded border px-2 aria-disabled:opacity-40"
                          [attr.aria-label]="'Keep day ' + day.number + ' overnight'"
                          [attr.aria-disabled]="state.stale()"
                          (click)="state.keep(day.number)"
                        >
                          Keep
                        </button>
                      }
                    </div>
                  }
                </li>
              }
            </ol>
            @if (days().length > 1) {
              <p class="text-muted-color text-xs">
                Move a night with these buttons or by dragging it on the map. A night you choose may
                add up to {{ grace }} of driving to its day.
              </p>
            }
          } @else {
            <p class="text-muted-color text-sm">{{ empty() }}</p>
          }
          <p aria-live="polite" class="text-muted-color text-xs">{{ state.announcement() }}</p>
          <app-traffic-settings />
        </div>
      } @else {
        <p class="text-muted-color text-sm">
          {{ store.error() ? 'Days are not available.' : 'Loading…' }}
        </p>
      }
    </app-panel>
  `,
})
export class DailyLegsPanel {
  protected readonly store = inject(TripStore);
  protected readonly state = inject(ScheduleState);
  private readonly route = inject(RouteState);
  private readonly traffic = inject(TrafficState);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly document = inject(DOCUMENT);
  /** The last control focused here, and the day it belongs to. */
  private last: { element: HTMLElement; day: string | undefined } | null = null;

  constructor() {
    // Rerouting can take away the focused button, which would drop focus to the page.
    afterRenderEffect(() => {
      this.days();
      const last = this.last;
      if (!last || last.element.isConnected) return;
      this.last = null;
      const active = this.document.activeElement;
      if (active && active !== this.document.body) return;
      const find = (selector: string) => this.element.querySelector<HTMLElement>(selector);
      const buttons = this.element.querySelectorAll<HTMLElement>('[data-day] button');
      (
        find(`[data-day="${last.day}"] button`) ??
        buttons[buttons.length - 1] ??
        find('input')
      )?.focus();
    });
  }

  protected focused({ target }: FocusEvent): void {
    const element = target as HTMLElement;
    this.last = { element, day: element.closest<HTMLElement>('[data-day]')?.dataset['day'] };
  }

  protected readonly grace = formatDuration(OVERNIGHT_GRACE_SECONDS);

  protected readonly empty = computed(() => {
    switch (this.route.status()) {
      case 'loading':
        return 'Calculating days…';
      case 'error':
        return 'Days need a route.';
      default:
        return 'Add at least two stops to plan days.';
    }
  });

  protected readonly days = computed(() =>
    (this.state.schedule()?.days ?? []).map((day) => this.describe(day)),
  );

  private describe(day: Day) {
    const { number, date, dayOffset, night, overLimitSeconds } = day;
    const stale = this.state.stale();
    const arrives = formatClock(day.arrivalMinutes, dayOffset);
    return {
      number,
      title: date ? `Day ${number}, ${formatDate(date)}` : `Day ${number}`,
      totals: `${formatDistance(day.distanceMeters)}, ${formatDuration(day.driveSeconds)} driving`,
      times: `Leave ${formatClock(day.startMinutes, dayOffset)}, arrive ${arrives}`,
      over: overLimitSeconds
        ? `${formatDuration(overLimitSeconds)} over your daily driving limit`
        : '',
      traffic: this.trafficText(day),
      night: night && {
        text: this.nightText(day),
        chosen: night.chosen,
        longVisit: night.longVisit,
        earlier: !stale && this.state.canMoveEarlier(day),
        later: !stale && this.state.canMoveLater(day),
      },
    };
  }

  /** Night placement and stop times stay on the router's figures; this is shown beside them. */
  private trafficText({ number, driveSeconds, arrivalMinutes, dayOffset }: Day): string {
    const traffic = this.traffic.traffic();
    const seconds = traffic?.daySeconds.get(number);
    if (seconds === undefined) return '';
    const source = this.traffic.fromTomTom() ? 'TomTom' : 'rule of thumb';
    const arrives = formatClock(arrivalMinutes + (seconds - driveSeconds) / 60, dayOffset);
    return `With typical traffic: ${formatDuration(seconds)} driving, arrive ${arrives} (estimated, ${source})`;
  }

  private nightText({ night }: Day): string {
    const stops = this.store.trip()?.stops ?? [];
    const { stopId, chosen, legIndex } = night!;
    if (stopId) {
      const name = stops.find(({ id }) => id === stopId)?.name ?? 'a stop';
      return `${chosen ? 'Overnight' : 'Suggested overnight'} at ${name}`;
    }
    const from = stops[legIndex]?.name;
    const to = stops[(legIndex + 1) % stops.length]?.name;
    return from && to ? `Suggested overnight between ${from} and ${to}` : 'Suggested overnight';
  }
}
