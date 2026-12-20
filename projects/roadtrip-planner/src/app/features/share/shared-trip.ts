import { Component, computed, input } from '@angular/core';
import type { StopCost, Trip } from '@roadtrip/core';
import { formatDuration } from '../route-builder/format';
import { ShareMap } from './share-map';

const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

/** What a shared trip holds: its settings and stops. Nothing here is computed from a route. */
@Component({
  selector: 'app-shared-trip',
  imports: [ShareMap],
  host: { class: 'block break-words' },
  template: `
    <h1 class="text-xl font-semibold">{{ trip().name }}</h1>
    <p class="text-muted-color mb-4 text-sm">Shared trip, read-only</p>

    <dl class="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      @for (detail of details(); track detail.term) {
        <dt class="font-medium">{{ detail.term }}</dt>
        <dd>{{ detail.value }}</dd>
      }
    </dl>

    @if (trip().stops.length) {
      <app-share-map class="mb-1 h-72" [stops]="trip().stops" />
      <p class="text-muted-color mb-4 text-sm">
        Markers show the stops in order. The driving route is not shown.
      </p>
    }

    <h2 class="mb-2 text-base font-semibold">Stops</h2>
    @if (!trip().stops.length) {
      <p class="text-sm">This trip has no stops.</p>
    }
    <ol class="flex flex-col gap-3">
      @for (stop of trip().stops; track stop.id; let index = $index) {
        <li class="border-surface rounded border p-3 text-sm">
          <h3 class="text-base font-semibold">{{ index + 1 }}. {{ stop.name }}</h3>
          <p class="text-muted-color">
            {{ stop.location.lat.toFixed(5) }}, {{ stop.location.lng.toFixed(5) }}
          </p>
          @if (stop.overnight) {
            <p>Overnight stay</p>
          }
          @if (stop.visitMinutes) {
            <p>Time at stop: {{ duration(stop.visitMinutes) }}</p>
          }
          @if (stop.note) {
            <p class="mt-1 whitespace-pre-line">{{ stop.note }}</p>
          }
          @if (stop.links.length) {
            <h4 class="mt-2 font-medium">Links</h4>
            <ul>
              @for (link of stop.links; track link.id) {
                <li>
                  <a class="text-primary underline" rel="noopener noreferrer" [href]="link.url">
                    {{ link.title || link.url }}
                  </a>
                </li>
              }
            </ul>
          }
          @if (stop.costs.length) {
            <h4 class="mt-2 font-medium">Costs</h4>
            <ul>
              @for (cost of stop.costs; track cost.id) {
                <li>{{ describe(cost) }}</li>
              }
            </ul>
          }
        </li>
      }
    </ol>
  `,
})
export class SharedTrip {
  readonly trip = input.required<Trip>();

  private readonly money = computed(
    () =>
      new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: this.trip().settings.currency,
      }),
  );

  protected readonly details = computed(() => {
    const { settings } = this.trip();
    const price = settings.fuelPricePerGallon;
    return [
      {
        term: 'Departure',
        value: settings.departureDate
          ? date.format(new Date(`${settings.departureDate}T00:00:00Z`))
          : 'Not decided',
      },
      { term: 'Day starts', value: settings.dayStartTime },
      { term: 'Most driving per day', value: this.duration(settings.maxDriveMinutesPerDay) },
      { term: 'Round trip', value: settings.roundTrip ? 'Yes' : 'No' },
      { term: 'Travelers', value: String(settings.travelers) },
      { term: 'Currency', value: settings.currency },
      { term: 'Fuel economy', value: `${settings.mpg} mpg` },
      ...(price === null
        ? []
        : [{ term: 'Fuel price per gallon', value: this.money().format(price) }]),
      { term: 'Longest detour', value: this.duration(settings.maxDetourMinutes) },
    ];
  });

  protected duration(minutes: number): string {
    return formatDuration(minutes * 60);
  }

  protected describe({ category, label, amount }: StopCost): string {
    const kind = category[0].toUpperCase() + category.slice(1);
    return `${label ? `${label} (${kind})` : kind}: ${this.money().format(amount)}`;
  }
}
