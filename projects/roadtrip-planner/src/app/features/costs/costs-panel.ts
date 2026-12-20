import { Component, computed, inject, resource } from '@angular/core';
import { estimateCosts, priceRoute, type CostPeriod } from '@roadtrip/core';
import { FUEL_PRICE_PROVIDER } from '../../providers/fuel-price.provider';
import { TOLL_PROVIDER } from '../../providers/toll.provider';
import { Panel } from '../../ui/panel';
import { formatDistance } from '../route-builder/format';
import { ScheduleState } from '../daily-legs/schedule-state';
import { RouteState } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';
import { VehicleStore } from '../vehicles/vehicle-store';
import { CostSettings } from './cost-settings';
import { formatMoney } from './money';
import { StopCosts } from './stop-costs';

/** Planner slot: the trip's cost estimate. */
@Component({
  selector: 'app-costs-panel',
  imports: [CostSettings, Panel, StopCosts],
  template: `
    <app-panel heading="Costs">
      @if (view(); as view) {
        <div class="flex flex-col gap-4 text-sm">
          <dl class="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
            @for (row of view.rows; track row.label) {
              <dt>{{ row.label }}</dt>
              <dd class="text-right">{{ row.value }}</dd>
            }
            <dt class="border-surface border-t pt-1 font-semibold">{{ view.totalLabel }}</dt>
            <dd class="border-surface border-t pt-1 text-right font-semibold">{{ view.total }}</dd>
            <dt>Each of {{ view.travelers }}</dt>
            <dd class="text-right">{{ view.perTraveler }}</dd>
          </dl>
          @if (view.note) {
            <p role="status">{{ view.note }}</p>
          }

          @if (view.periods.length) {
            <div>
              <h3 class="font-semibold">{{ view.periodHeading }}</h3>
              <ol aria-label="Cost breakdown" class="mt-1 flex flex-col gap-2">
                @for (period of view.periods; track $index) {
                  <li>
                    <div class="flex justify-between gap-3">
                      <span class="min-w-0 break-words">{{ period.title }}</span>
                      <span class="font-semibold">{{ period.total }}</span>
                    </div>
                    <div class="text-muted-color">{{ period.detail }}</div>
                  </li>
                }
              </ol>
            </div>
          }

          <app-cost-settings [electric]="electric()" />
          <app-stop-costs />

          @if (view.sources.length) {
            <div class="text-muted-color">
              <h3 class="font-semibold">About these estimates</h3>
              <ul class="list-disc pl-5">
                @for (source of view.sources; track source) {
                  <li>{{ source }}</li>
                }
              </ul>
            </div>
          }
        </div>
      } @else {
        <p class="text-muted-color text-sm">
          {{ store.error() ? 'Costs are not available.' : 'Loading…' }}
        </p>
      }
    </app-panel>
  `,
})
export class CostsPanel {
  protected readonly store = inject(TripStore);
  private readonly routeState = inject(RouteState);
  private readonly fuel = inject(FUEL_PRICE_PROVIDER);
  private readonly toll = inject(TOLL_PROVIDER);
  private readonly schedule = inject(ScheduleState);
  private readonly vehicles = inject(VehicleStore);

  /** An electric vehicle burns no fuel, so none is priced from the trip's mpg. */
  protected readonly electric = computed(() => this.vehicles.selected()?.kind === 'electric');

  /** Where each day ends along the route; undefined while there are no current days. */
  private readonly dayEndsMeters = computed(() => {
    const days = this.schedule.stale() ? undefined : this.schedule.schedule()?.days;
    let meters = 0;
    return days?.map((day) => (meters += day.distanceMeters));
  });

  /** Compared by value, so that other edits to the trip do not price the route again. */
  private readonly request = computed(
    () => {
      const route = this.routeState.route();
      const trip = this.store.trip();
      return route && trip
        ? { route, fuelPricePerGallon: trip.settings.fuelPricePerGallon }
        : undefined;
    },
    {
      equal: (a, b) => a?.route === b?.route && a?.fuelPricePerGallon === b?.fuelPricePerGallon,
    },
  );

  private readonly prices = resource({
    params: () => this.request(),
    loader: ({ params: { route, fuelPricePerGallon }, abortSignal }) =>
      priceRoute(
        route,
        { fuel: this.fuel, toll: this.toll },
        { fuelPricePerGallon },
        { signal: abortSignal },
      ),
  });

  protected readonly view = computed(() => {
    const trip = this.store.trip();
    if (!trip) return null;
    const route = this.prices.hasValue() ? this.routeState.route() : null;
    const estimate = estimateCosts({
      trip,
      route,
      prices: this.prices.hasValue() ? this.prices.value() : [],
      dayEndsMeters: route ? this.dayEndsMeters() : undefined,
      noFuel: this.electric(),
    });
    const { currency, travelers, fuelPricePerGallon, roundTrip } = trip.settings;
    const money = (amount: number | null) =>
      amount === null ? 'Not available' : formatMoney(amount, currency);
    const { entered, fuel, tolls, periods } = estimate;

    const electric = this.electric();
    const noFuel = fuel === null && !electric;
    const missing = [
      ...(electric ? ['charging'] : []),
      ...(noFuel ? ['fuel'] : []),
      ...(tolls === null ? ['tolls'] : []),
    ];
    const other = entered.activity + entered.food + entered.parking + entered.other;
    const name = (i: number) => trip.stops[i % trip.stops.length].name || `Stop ${i + 1}`;

    const sources = estimate.fuelSources.map(
      (price) =>
        `Fuel, estimated: ${formatMoney(price.pricePerGallon, price.currency, 3)} per gallon, ` +
        `${price.source}${price.asOf ? `, ${price.asOf}` : ''}. ` +
        `Each leg is priced where it starts. Regions are approximate.`,
    );
    if (electric) {
      sources.push(
        'Charging costs are not estimated. Add what you expect to pay under “Lodging and stop costs”, as “Other”.',
      );
    } else if (fuelPricePerGallon !== null && fuel !== null) {
      sources.push(`Fuel: your price, ${formatMoney(fuelPricePerGallon, currency, 3)} per gallon.`);
    }
    for (const source of estimate.tollSources) {
      sources.push(
        `Tolls, rough estimate: ${source.source}${source.asOf ? `, ${source.asOf}` : ''}, ` +
          `applied to the tolled distance the router reports. That distance is an upper bound ` +
          `and can be far too long. Ohio’s rate is among the lowest in the country, other ` +
          `roads charge more, and flat bridge and tunnel tolls can be badly underestimated.`,
      );
    }

    return {
      rows: [
        electric
          ? { label: 'Charging', value: 'Not estimated' }
          : {
              label: fuelPricePerGallon === null ? 'Fuel (estimated)' : 'Fuel',
              value: money(fuel),
            },
        { label: tolls ? 'Tolls (rough estimate)' : 'Tolls', value: money(tolls) },
        { label: 'Lodging', value: money(entered.lodging) },
        { label: 'Other stop costs', value: money(other) },
      ],
      totalLabel: missing.length ? `Total without ${missing.join(' and ')}` : 'Total',
      total: money(estimate.total),
      travelers: travelers === 1 ? '1 traveler' : `${travelers} travelers`,
      perTraveler: money(estimate.perTraveler),
      note: this.note(noFuel, tolls === null, !!route, currency),
      periodHeading: estimate.periodKind === 'day' ? 'By day' : 'By leg',
      periods: periods.map((period: CostPeriod, i) => ({
        title:
          estimate.periodKind === 'day'
            ? `Day ${i + 1}`
            : `Leg ${i + 1}: ${name(i)} to ${name(roundTrip ? i + 1 : Math.min(i + 1, trip.stops.length - 1))}`,
        total: money(period.total),
        detail: [
          formatDistance(period.distanceMeters),
          electric ? 'charging not estimated' : `fuel ${money(period.fuel)}`,
          `tolls ${money(period.tolls)}`,
          `stops ${money(period.enteredTotal)}`,
        ].join(' · '),
      })),
      sources,
    };
  });

  private note(noFuel: boolean, noTolls: boolean, priced: boolean, currency: string): string {
    if (!noFuel && !noTolls) return '';
    if (!priced) {
      const electric = this.electric();
      if (this.routeState.status() === 'error') {
        const what = electric ? 'Tolls' : 'Fuel and tolls';
        return `${what} need a route, which could not be calculated.`;
      }
      return `Calculating ${electric ? 'tolls' : 'fuel and tolls'}…`;
    }
    if (currency !== 'USD') {
      const own = noFuel ? ` Enter your own fuel price in ${currency}.` : '';
      return `Built-in estimates are in US dollars only, so none is made in ${currency}.${own}`;
    }
    return [
      ...(noTolls
        ? ['This route has tolls whose length is unknown, so they are not estimated.']
        : []),
      ...(noFuel ? ['No fuel price is available. Enter your own below.'] : []),
    ].join(' ');
  }
}
