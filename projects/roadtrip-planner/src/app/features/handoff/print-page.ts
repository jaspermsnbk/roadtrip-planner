import { DOCUMENT } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { LngLat, RouteLeg, Stop } from '@roadtrip/core';
import { Button } from '../../ui/button';
import { formatClock, formatDate } from '../daily-legs/format';
import { ScheduleState } from '../daily-legs/schedule-state';
import { formatDistance, formatDuration } from '../route-builder/format';
import { RouteState } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';

/** The open trip as a plain itinerary, for paper or PDF. */
@Component({
  selector: 'app-print-page',
  imports: [Button, RouterLink],
  host: { class: 'mx-auto block max-w-3xl p-4 break-words' },
  template: `
    <div class="mb-4 flex flex-wrap items-center gap-4 print:hidden">
      <a class="text-primary py-1 underline" routerLink="/">Back to planner</a>
      <app-button label="Print" [disabled]="!ready()" (pressed)="print()" />
    </div>
    @if (store.trip(); as trip) {
      <h1 class="text-xl font-semibold">{{ trip.name }}</h1>
      @if (trip.settings.departureDate; as date) {
        <p>Departs {{ date }}</p>
      }
      <p role="status">
        @switch (state.status()) {
          @case ('loading') {
            Calculating route…
          }
          @case ('ready') {
            @if (total(); as total) {
              Total drive: {{ total }}{{ trip.settings.roundTrip ? ' (round trip)' : '' }}
            }
          }
          @case ('error') {
            Drive times are not included. {{ state.error() }}
          }
        }
      </p>
      @if (days().length) {
        <h2 class="mt-4 font-semibold">Days</h2>
        <ul aria-label="Days" class="text-sm">
          @for (day of days(); track day.number) {
            <li class="break-inside-avoid py-1">
              <span class="font-semibold">{{ day.title }}:</span> {{ day.text }}
            </li>
          }
        </ul>
      }
      @if (trip.stops.length) {
        <ol class="mt-4 list-decimal pl-6">
          @for (stop of trip.stops; track stop.id; let i = $index) {
            <li class="border-surface border-b py-3">
              <div class="break-inside-avoid">
                <h2 class="font-semibold">{{ stop.name }}</h2>
                <p class="text-sm">{{ coordinates(stop.location) }}</p>
                @if (stop.overnight) {
                  <p class="text-sm font-semibold">Overnight stay</p>
                }
                @if (stop.visitMinutes) {
                  <p class="text-sm">Time here: {{ duration(stop.visitMinutes * 60) }}</p>
                }
              </div>
              @if (stop.note) {
                <p class="text-sm whitespace-pre-wrap">{{ stop.note }}</p>
              }
              @if (stop.links.length) {
                <ul class="text-sm">
                  @for (link of stop.links; track link.id) {
                    <li>
                      @if (link.title) {
                        {{ link.title }}:
                      }
                      <a class="underline" rel="noopener noreferrer" [href]="link.url">{{
                        link.url
                      }}</a>
                    </li>
                  }
                </ul>
              }
              @if (stop.costs.length) {
                <ul class="text-sm">
                  @for (cost of stop.costs; track cost.id) {
                    <li>
                      {{ cost.label || cost.category }}:
                      {{ money(cost.amount, trip.settings.currency) }}
                    </li>
                  }
                </ul>
              }
              @if (drives()[i]; as drive) {
                <p class="text-muted-color mt-2 text-sm">{{ drive }}</p>
              }
              @for (line of breaks().get(stop.id); track $index) {
                <p class="text-sm font-semibold">{{ line }}</p>
              }
            </li>
          }
        </ol>
      } @else {
        <p class="mt-4">This trip has no stops yet.</p>
      }
    } @else {
      <h1 class="text-xl font-semibold">Printable itinerary</h1>
      <p role="status">{{ store.error() ?? 'Loading…' }}</p>
    }
  `,
})
export default class PrintPage {
  protected readonly store = inject(TripStore);
  protected readonly state = inject(RouteState);
  private readonly document = inject(DOCUMENT);
  private readonly schedule = inject(ScheduleState);

  /** Printing while the route loads would leave the drive times out. */
  protected readonly ready = computed(
    () => !!this.store.trip() && this.state.status() !== 'loading',
  );

  protected readonly total = computed(() => {
    const route = this.state.route();
    return route ? describeDrive(route.distanceMeters, route.durationSeconds) : '';
  });

  /** The drive leaving each stop, if there is one. */
  protected readonly drives = computed(() => {
    const stops: readonly Stop[] = this.store.trip()?.stops ?? [];
    const legs: readonly RouteLeg[] = this.state.route()?.legs ?? [];
    return legs.map((leg, i) => {
      const next = stops[(i + 1) % stops.length];
      return next
        ? `Drive to ${next.name}: ${describeDrive(leg.distanceMeters, leg.durationSeconds)}`
        : '';
    });
  });

  private readonly scheduled = computed(() =>
    this.schedule.stale() ? [] : (this.schedule.schedule()?.days ?? []),
  );

  protected readonly days = computed(() => {
    const stops = this.store.trip()?.stops ?? [];
    return this.scheduled().map((day) => {
      const { number, date, dayOffset, night } = day;
      const slept = stops.find(({ id }) => id === night?.stopId);
      const end = !night
        ? 'end of the trip'
        : slept
          ? `overnight at ${slept.name}`
          : `suggested overnight at ${coordinates(night.location)}`;
      return {
        number,
        title: date ? `Day ${number}, ${formatDate(date)}` : `Day ${number}`,
        text:
          `${describeDrive(day.distanceMeters, day.driveSeconds)} driving, ` +
          `leave ${formatClock(day.startMinutes, dayOffset)}, ` +
          `arrive ${formatClock(day.arrivalMinutes, dayOffset)}, ${end}`,
      };
    });
  });

  /** Where days end, by the stop slept at or driven from. */
  protected readonly breaks = computed(() => {
    const stops = this.store.trip()?.stops ?? [];
    const result = new Map<string, string[]>();
    for (const { number, night } of this.scheduled()) {
      if (!night) continue;
      const id = night.stopId ?? stops[night.legIndex]?.id ?? '';
      const line = night.stopId
        ? `End of day ${number}: overnight here`
        : `End of day ${number} on the way: suggested overnight at ${coordinates(night.location)}`;
      result.set(id, [...(result.get(id) ?? []), line]);
    }
    return result;
  });

  protected readonly coordinates = coordinates;
  protected readonly duration = formatDuration;

  protected money(amount: number, currency: string): string {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
  }

  protected print(): void {
    this.document.defaultView?.print();
  }
}

function coordinates({ lat, lng }: LngLat): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function describeDrive(meters: number, seconds: number): string {
  return `${formatDistance(meters)}, ${formatDuration(seconds)}`;
}
