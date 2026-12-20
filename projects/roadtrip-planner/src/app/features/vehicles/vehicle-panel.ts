import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  linkedSignal,
  signal,
} from '@angular/core';
import {
  planRefuels,
  TRIP_LIMITS,
  vehicleRangeMeters,
  type LngLat,
  type RefuelSuggestion,
  type Vehicle,
} from '@roadtrip/core';
import { GEOCODING_PROVIDER } from '../../providers/geocoding.provider';
import { Checkbox } from '../../ui/checkbox';
import { Panel } from '../../ui/panel';
import { Select } from '../../ui/select';
import { formatDistance } from '../route-builder/format';
import { RouteState } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';
import { VehicleForm } from './vehicle-form';
import { VehicleStore, type VehicleDraft } from './vehicle-store';

const PLACEHOLDER = 'Fuel stop';

/** Planner slot owned by T14 and T15: the traveler's vehicles and how far they get. */
@Component({
  selector: 'app-vehicle-panel',
  imports: [Checkbox, Panel, Select, VehicleForm],
  template: `
    <app-panel heading="Vehicle and range">
      <div class="flex flex-col gap-3 text-sm">
        @if (vehicles.vehicles().length) {
          <app-select
            label="Vehicle"
            [options]="options()"
            [value]="vehicles.selected()?.id ?? ''"
            (valueChange)="select($event)"
          />
        } @else if (!editing()) {
          <p class="text-muted-color">
            Save your car’s fuel economy and tank size to be warned before it runs low.
          </p>
        }
        @if (vehicles.failed()) {
          <p role="alert" class="text-red-700">
            Your vehicles could not be saved. Check that this browser allows sites to store data.
          </p>
        }

        @if (editing(); as editing) {
          <app-vehicle-form
            [vehicle]="editing.vehicle"
            (saved)="save($event)"
            (cancelled)="close()"
          />
        } @else {
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              class="add border-surface-500 min-h-8 rounded border px-3"
              (click)="open(null)"
            >
              Add vehicle
            </button>
            @if (vehicles.selected(); as vehicle) {
              <button
                type="button"
                class="edit border-surface-500 min-h-8 rounded border px-3"
                [attr.aria-label]="'Edit ' + vehicle.name"
                (click)="open(vehicle)"
              >
                Edit
              </button>
              <button
                type="button"
                class="border-surface-500 min-h-8 rounded border px-3"
                [attr.aria-label]="'Delete ' + vehicle.name"
                (click)="remove(vehicle)"
              >
                Delete
              </button>
            }
          </div>
        }

        @if (range(); as range) {
          <p>{{ range.summary }}</p>
          @if (range.otherMpg; as other) {
            <p>Costs for this trip use {{ other.trip }} mpg, not this vehicle’s.</p>
            <button
              type="button"
              class="use-mpg border-surface-500 min-h-8 self-start rounded border px-3"
              (click)="useMpg(other.vehicle)"
            >
              Use {{ other.vehicle }} mpg for costs
            </button>
          }
        }

        <!-- Always present, so that what appears in it is read out. -->
        <p role="status" tabindex="-1" class="status empty:-mt-3">{{ status() }}</p>

        @if (range(); as range) {
          @if (range.longLegs.length) {
            <ul aria-label="Legs longer than the range" class="flex flex-col gap-1 text-amber-800">
              @for (leg of range.longLegs; track leg.index) {
                <li class="font-medium">{{ leg.text }}</li>
              }
            </ul>
          }
          @if (range.suggestions.length) {
            <ol aria-label="Suggested fuel stops" class="flex flex-col gap-2">
              @for (suggestion of range.suggestions; track $index) {
                <li class="flex items-start justify-between gap-2">
                  <span class="min-w-0 break-words">{{ suggestion.text }}</span>
                  @if (suggestion.stop; as stop) {
                    <button
                      type="button"
                      class="border-surface-500 min-h-8 shrink-0 rounded border px-2"
                      [attr.aria-label]="'Fill up here, at ' + stop.name"
                      (click)="fillUpAt(stop.id, stop.name)"
                    >
                      Fill up here
                    </button>
                  } @else {
                    <button
                      type="button"
                      class="border-surface-500 min-h-8 shrink-0 rounded border px-2"
                      [attr.aria-label]="'Add stop for fuel ' + suggestion.where"
                      (click)="add(suggestion.at)"
                    >
                      Add stop
                    </button>
                  }
                </li>
              }
            </ol>
            @if (range.hasPoints) {
              <p class="text-muted-color">
                Points between stops are on the route, not gas stations. To find one, search for
                “Fuel” under “Along the way”, add it and tick it below.
              </p>
            }
          }
          @if (range.stops.length) {
            <details>
              <summary class="cursor-pointer font-medium">Where you fill up</summary>
              <fieldset class="mt-1">
                <legend class="sr-only">Stops where you fill up</legend>
                @for (stop of range.stops; track stop.id) {
                  <app-checkbox
                    [label]="'Fill up at ' + stop.name"
                    [checked]="stop.refuel"
                    (checkedChange)="setRefuel(stop.id, $event)"
                  />
                }
              </fieldset>
            </details>
          }
        }
      </div>
    </app-panel>
  `,
})
export class VehiclePanel {
  protected readonly vehicles = inject(VehicleStore);
  private readonly store = inject(TripStore);
  private readonly route = inject(RouteState);
  private readonly geocoding = inject(GEOCODING_PROVIDER);
  private readonly injector = inject(Injector);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  /** The open form, if any. */
  protected readonly editing = signal<{ readonly vehicle: Vehicle | null } | null>(null);
  /** Says that a stop was added, until the next choice here or another trip. */
  private readonly tripId = computed(() => this.store.trip()?.id);
  private readonly added = linkedSignal({
    source: this.tripId,
    computation: () => '',
  });

  protected readonly options = computed(() => [
    ...(this.vehicles.selected() ? [] : [{ value: '', label: 'Choose a vehicle' }]),
    ...this.vehicles.vehicles().map(({ id, name }) => ({ value: id, label: name })),
  ]);

  private readonly plan = computed(() => {
    const trip = this.store.trip();
    const route = this.route.route();
    const vehicle = this.vehicles.selected();
    return trip && route && vehicle
      ? planRefuels({
          stops: trip.stops,
          legs: route.legs,
          settings: trip.settings,
          rangeMeters: vehicleRangeMeters(vehicle),
        })
      : null;
  });

  protected readonly range = computed(() => {
    const trip = this.store.trip();
    const vehicle = this.vehicles.selected();
    if (!trip || !vehicle) return null;
    const { stops, settings } = trip;
    const meters = vehicleRangeMeters(vehicle);
    const name = (i: number) => stops[i % stops.length]?.name || `stop ${(i % stops.length) + 1}`;
    const between = (leg: number) => `between ${name(leg)} and ${name(leg + 1)}`;
    const plan = this.plan();
    const legs = this.route.route()?.legs;
    // The start fills the tank anyway, and the end of a one-way trip is too late to matter.
    const fillable = settings.roundTrip ? stops.slice(1) : stops.slice(1, -1);
    return {
      summary:
        `Range: about ${formatDistance(meters)} on a full tank. You are assumed to start full ` +
        `and to fill up only where you say or where suggested.`,
      otherMpg: settings.mpg === vehicle.mpg ? null : { trip: settings.mpg, vehicle: vehicle.mpg },
      longLegs: (plan?.longLegs ?? []).map((index) => ({
        index,
        text:
          `Leg ${index + 1}, ${name(index)} to ${name(index + 1)}: ` +
          `${formatDistance(legs![index].distanceMeters)}, longer than your range.`,
      })),
      suggestions: (plan?.suggestions ?? []).map((at) => {
        const far = `about ${formatDistance(at.distanceMeters)} from the start`;
        return {
          at,
          where: `at ${formatDistance(at.distanceMeters)}`,
          stop: at.atStop ? { id: stops[at.legIndex].id, name: name(at.legIndex) } : null,
          text: at.atStop
            ? `Fill up at ${name(at.legIndex)}, ${far}, before driving on to ${name(at.legIndex + 1)}.`
            : `Fill up ${far}, ${between(at.legIndex)}.`,
        };
      }),
      hasPoints: !!plan?.suggestions.some((at) => !at.atStop),
      stops: fillable.map((stop, i) => ({
        id: stop.id,
        name: stop.name || `stop ${i + 2}`,
        refuel: !!stop.refuel,
      })),
    };
  });

  protected readonly status = computed(() => {
    if (!this.vehicles.selected() || !this.store.trip()) return '';
    const plan = this.plan();
    let found: string;
    if (!plan) {
      found =
        this.route.status() === 'loading'
          ? 'Checking the range…'
          : this.route.status() === 'error'
            ? 'The range cannot be checked without a route.'
            : 'Add at least two stops to check the range.';
    } else {
      const count = plan.suggestions.length;
      found = !count
        ? 'No fuel stop needed.'
        : plan.truncated
          ? `More than ${count} fuel stops needed; the first ${count} are listed.`
          : `${count} fuel ${count === 1 ? 'stop' : 'stops'} suggested.`;
    }
    return `${this.added()} ${found}`.trim();
  });

  protected select(id: string): void {
    this.added.set('');
    this.vehicles.select(id);
    const vehicle = this.vehicles.selected();
    if (vehicle) this.useMpg(vehicle.mpg);
  }

  protected open(vehicle: Vehicle | null): void {
    this.editing.set({ vehicle });
  }

  protected save(draft: VehicleDraft): void {
    const vehicle = this.vehicles.save(draft, this.editing()!.vehicle?.id);
    this.useMpg(vehicle.mpg);
    this.close();
  }

  protected close(): void {
    const button = this.editing()?.vehicle ? '.edit' : '.add';
    this.editing.set(null);
    this.focus(button);
  }

  protected remove({ id }: Vehicle): void {
    this.vehicles.remove(id);
    this.focus('.add');
  }

  /** The cost estimate follows the vehicle in use. */
  protected useMpg(mpg: number): void {
    if (this.store.trip() && this.store.trip()!.settings.mpg !== mpg) {
      this.store.updateSettings({ mpg });
      // The button that did this is gone.
      this.focus('.status', true);
    }
  }

  protected setRefuel(stopId: string, refuel: boolean): void {
    this.added.set('');
    this.store.updateStop(stopId, { refuel });
  }

  /** For a suggestion at a stop already on the route. */
  protected fillUpAt(stopId: string, name: string): void {
    this.setRefuel(stopId, true);
    this.added.set(`You now fill up at ${name}.`);
    // The list is rebuilt, without this button.
    this.focus('.status');
  }

  protected add({ legIndex, location }: RefuelSuggestion): void {
    const stopId = this.store.addStop({ name: PLACEHOLDER, location, refuel: true }, legIndex + 1);
    this.added.set('Fuel stop added.');
    // The list is rebuilt for the new route.
    this.focus('.status');
    void this.name(this.store.trip()!.id, stopId, location);
  }

  /** Focuses an element once drawn; with `ifLost`, only when the focused one has gone. */
  private focus(selector: string, ifLost = false): void {
    afterNextRender(
      () => {
        const active = this.element.ownerDocument.activeElement;
        if (ifLost && active && active !== this.element.ownerDocument.body) return;
        this.element.querySelector<HTMLElement>(selector)?.focus();
      },
      { injector: this.injector },
    );
  }

  private async name(tripId: string, stopId: string, location: LngLat): Promise<void> {
    const place = await this.geocoding.reverse(location).catch(() => null);
    const trip = this.store.trip();
    const stop = trip?.id === tripId ? trip.stops.find(({ id }) => id === stopId) : undefined;
    // Not if it has since been renamed.
    if (!place || stop?.name !== PLACEHOLDER) return;
    const name = `${PLACEHOLDER} near ${place.name}`.slice(0, TRIP_LIMITS.name);
    this.store.updateStop(stopId, { name });
  }
}
