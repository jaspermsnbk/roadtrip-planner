import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import {
  abetterRoutePlannerUrl,
  CHARGE_TO,
  estimateChargeMinutes,
  planRefuels,
  refillRangeMeters,
  TRIP_LIMITS,
  vehicleRangeMeters,
  type LngLat,
  type RefuelSuggestion,
  type Stop,
  type Vehicle,
  type VehicleDraft,
} from '@roadtrip/core';
import { GEOCODING_PROVIDER } from '../../providers/geocoding.provider';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Dialog } from '../../ui/dialog';
import { Panel } from '../../ui/panel';
import { Select } from '../../ui/select';
import { Session } from '../account/session';
import { CoEditing } from '../coediting/co-editing';
import { formatDistance } from '../route-builder/format';
import { RouteState } from '../route-builder/route-state';
import { describeProblem } from '../trips/messages';
import { TripStore } from '../trips/trip-store';
import { VehicleForm } from './vehicle-form';
import { VehicleStore, vehicleContent } from './vehicle-store';
import { VehicleSync, deviceCopyName } from './vehicle-sync';

/** What differs between filling up and charging. */
const WORDS = {
  fuel: {
    placeholder: 'Fuel stop',
    stop: 'fuel stop',
    add: 'Add stop for fuel',
    verb: 'Fill up',
    where: 'Where you fill up',
    legend: 'Stops where you fill up',
    list: 'Suggested fuel stops',
    hint: 'Points between stops are on the route, not gas stations. To find one, search for “Gas stations” under “Along the way”, add it and tick it below.',
  },
  electric: {
    placeholder: 'Charging stop',
    stop: 'charging stop',
    add: 'Add stop to charge',
    verb: 'Charge',
    where: 'Where you charge',
    legend: 'Stops where you charge',
    list: 'Suggested charging stops',
    hint: 'Points between stops are on the route, not chargers. To find one, search for “EV chargers” under “Along the way” and add it: a charger added there is marked to charge at.',
  },
};

/** The mark that says this kind of vehicle is refilled at a stop. */
const flag = (kind: Vehicle['kind']) => (kind === 'electric' ? 'charge' : 'refuel');

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** Planner slot owned by T14 and T15: the traveler's vehicles and how far they get. */
@Component({
  selector: 'app-vehicle-panel',
  imports: [Button, Checkbox, Dialog, Panel, Select, VehicleForm],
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
            Save your car’s fuel or battery details to be warned before it runs low.
          </p>
        }
        @if (vehicles.failed()) {
          <p role="alert" class="text-red-700">
            Your vehicles could not be saved. Check that this browser allows sites to store data.
          </p>
        }
        <!-- Always present, so that a notice is read out when it appears. -->
        <div #notices aria-live="polite" tabindex="-1" class="notices empty:-mt-3">
          @for (notice of sync.notices(); track notice.id) {
            <div class="border-surface-500 mb-2 flex items-start gap-3 rounded border p-2">
              <p class="min-w-0 flex-1 break-words">{{ notice.text }}</p>
              <button
                type="button"
                class="border-surface-500 min-h-8 shrink-0 rounded border px-2"
                [attr.aria-label]="'Dismiss: ' + notice.text"
                (click)="dismiss(notice.id)"
              >
                Dismiss
              </button>
            </div>
          }
        </div>
        @if (problem()) {
          <p role="alert" class="text-red-700">{{ problem() }}</p>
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

        @if (account(); as account) {
          <div class="flex flex-col items-start gap-2">
            <p role="status" tabindex="-1" class="save-state empty:-mt-2">{{ account.message }}</p>
            @if (account.save; as save) {
              <button
                type="button"
                class="save-account border-surface-500 min-h-8 rounded border px-3"
                [attr.aria-label]="'Save to account: ' + save.name"
                (click)="saveToAccount(save.id, save.user)"
              >
                Save to account
              </button>
            }
            @if (account.unlink; as unlink) {
              <button
                type="button"
                class="border-surface-500 min-h-8 rounded border px-3"
                [attr.aria-label]="'Remove from account: ' + unlink.name"
                (click)="ask('unlink', unlink)"
              >
                Remove from account
              </button>
            }
          </div>
        }

        @if (range(); as range) {
          <p>{{ range.summary }}</p>
          @if (range.estimateNote; as note) {
            <p class="text-muted-color">{{ note }}</p>
          }
          @if (range.otherMpg; as other) {
            <p>
              Costs for this trip use {{ other.trip }} mpg, not this vehicle’s.
              @if (shared()) {
                This trip is shared: changing it changes the estimate for everyone editing.
              }
            </p>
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
            <ol [attr.aria-label]="range.words.list" class="flex flex-col gap-2">
              @for (suggestion of range.suggestions; track $index) {
                <li class="flex items-start justify-between gap-2">
                  <span class="min-w-0 break-words">{{ suggestion.text }}</span>
                  @if (suggestion.stop; as stop) {
                    <button
                      type="button"
                      class="border-surface-500 min-h-8 shrink-0 rounded border px-2"
                      [attr.aria-label]="range.words.verb + ' here, at ' + stop.name"
                      (click)="fillUpAt(stop.id, stop.name)"
                    >
                      {{ range.words.verb }} here
                    </button>
                  } @else {
                    <button
                      type="button"
                      class="border-surface-500 min-h-8 shrink-0 rounded border px-2"
                      [attr.aria-label]="range.words.add + ' ' + suggestion.where"
                      (click)="add(suggestion.at)"
                    >
                      Add stop
                    </button>
                  }
                </li>
              }
            </ol>
            @if (range.hasPoints) {
              <p class="text-muted-color">{{ range.words.hint }}</p>
            }
          }
          @if (range.stops.length) {
            <details>
              <summary class="cursor-pointer font-medium">{{ range.words.where }}</summary>
              <fieldset class="mt-1">
                <legend class="sr-only">{{ range.words.legend }}</legend>
                @for (stop of range.stops; track stop.id) {
                  <app-checkbox
                    [label]="range.words.verb + ' at ' + stop.name"
                    [checked]="stop.refuel"
                    (checkedChange)="setRefuel(stop.id, $event)"
                  />
                  @if (stop.time) {
                    <p class="text-muted-color mb-1 pl-7">{{ stop.time }}</p>
                  }
                }
              </fieldset>
            </details>
          }
          @if (range.abrp; as url) {
            <div>
              <a
                class="text-primary inline-block min-h-6 underline"
                [href]="url"
                target="_blank"
                rel="noopener noreferrer"
                >Full EV routing in A Better Route Planner (opens in a new tab)</a
              >
              <p class="text-muted-color">
                The link sends your stops’ names and locations to that site. Choose your car there;
                if none was selected, choose one and open this link again.
              </p>
            </div>
          }
        }
      </div>
    </app-panel>

    <app-dialog [header]="dialogHeader()" [(visible)]="asking">
      @if (question(); as question) {
        @if (question.action === 'unlink') {
          <p class="mb-3 break-words">
            “{{ question.name }}” stays in this browser and will be removed from your account. Your
            other devices keep the copies they have, no longer linked.
          </p>
        } @else if (question.user) {
          <p class="mb-3 break-words">
            “{{ question.name }}” will be deleted from this browser and from your account. Your
            other devices keep the copies they have, no longer linked.
          </p>
        } @else {
          <p class="mb-3 break-words">
            “{{ question.name }}” will be deleted from this browser only. It stays in the account it
            is saved to, and comes back when that account syncs here.
          </p>
        }
        <div class="flex justify-end gap-2">
          <app-button label="Cancel" variant="secondary" (pressed)="asking.set(false)" />
          <app-button
            [label]="question.action === 'unlink' ? 'Remove' : 'Delete vehicle'"
            (pressed)="answer()"
          />
        </div>
      }
    </app-dialog>
  `,
})
export class VehiclePanel {
  protected readonly vehicles = inject(VehicleStore);
  protected readonly sync = inject(VehicleSync);
  private readonly session = inject(Session);
  private readonly noticeRegion = viewChild.required<ElementRef<HTMLElement>>('notices');
  private readonly store = inject(TripStore);
  private readonly route = inject(RouteState);
  private readonly coEditing = inject(CoEditing);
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

  /** Others edit this trip too, so its settings are not this traveler's alone. */
  protected readonly shared = computed(() => !!this.coEditing.link());

  /** What a confirmation is about, and the account it may change: null for none. */
  protected readonly question = signal<{
    readonly action: 'unlink' | 'delete';
    readonly id: string;
    readonly name: string;
    readonly user: string | null;
  } | null>(null);
  /** Closed when someone else signs in: what was asked of one user is nothing to the next. */
  protected readonly asking = linkedSignal({
    source: () => this.session.user()?.id,
    computation: () => false,
  });
  protected readonly problem = linkedSignal({
    source: () => this.session.user()?.id,
    computation: () => '',
  });
  protected readonly dialogHeader = computed(() =>
    this.question()?.action === 'unlink' ? 'Remove from account?' : 'Delete vehicle?',
  );

  /** The selected vehicle's place in the account, and what can be done about it. */
  protected readonly account = computed(() => {
    const vehicle = this.vehicles.selected();
    if (!this.sync.available || !vehicle) return null;
    const { id, name } = vehicle;
    const { state, message } = this.sync.status(id);
    const user = this.session.user()?.id;
    const link = this.vehicles.links()[id];
    return {
      message,
      save: state === 'none' && user ? { id, name, user } : null,
      unlink:
        link && link.removed === undefined && this.sync.mayRemove(id)
          ? { id, name, user: link.user }
          : null,
    };
  });

  protected readonly options = computed(() => [
    { value: '', label: this.vehicles.selected() ? 'No vehicle' : 'Choose a vehicle' },
    ...this.vehicles.vehicles().map(({ id, name }) => ({ value: id, label: name })),
  ]);

  private readonly plan = computed(() => {
    const trip = this.store.trip();
    const route = this.route.route();
    const vehicle = this.vehicles.selected();
    return trip && route && vehicle
      ? planRefuels({
          stops: trip.stops.map((stop) => ({ ...stop, refuel: !!stop[flag(vehicle.kind)] })),
          legs: route.legs,
          settings: trip.settings,
          rangeMeters: vehicleRangeMeters(vehicle),
          refillRangeMeters: refillRangeMeters(vehicle),
        })
      : null;
  });

  protected readonly range = computed(() => {
    const trip = this.store.trip();
    const vehicle = this.vehicles.selected();
    if (!trip || !vehicle) return null;
    const { stops, settings } = trip;
    const meters = vehicleRangeMeters(vehicle);
    const electric = vehicle.kind === 'electric' ? vehicle : null;
    const words = WORDS[vehicle.kind];
    const name = (i: number) => stops[i % stops.length]?.name || `stop ${(i % stops.length) + 1}`;
    const between = (leg: number) => `between ${name(leg)} and ${name(leg + 1)}`;
    const plan = this.plan();
    const legs = this.route.route()?.legs;
    // The start fills the tank anyway, and the end of a one-way trip is too late to matter.
    const fillable = settings.roundTrip ? stops.slice(1) : stops.slice(1, -1);
    /** How long a charge takes there; '' for a car that burns fuel. */
    const charge = (remaining: number) => {
      if (!electric) return '';
      const minutes = estimateChargeMinutes(electric, remaining);
      const arrive = `arriving with about ${percent(remaining / meters)}`;
      return minutes
        ? `About ${minutes} min to charge to ${percent(CHARGE_TO)} (estimated), ${arrive}.`
        : `No charge needed yet (estimated), ${arrive}.`;
    };
    const arrivals = new Map(
      plan?.marked.map(({ stopIndex, remainingMeters }) => [stopIndex, remainingMeters]),
    );
    return {
      words,
      summary: electric
        ? `Range: about ${formatDistance(meters)} on a full battery. You are assumed to start ` +
          `full, and to charge to ${percent(CHARGE_TO)} only where you say or where suggested.`
        : `Range: about ${formatDistance(meters)} on a full tank. You are assumed to start full ` +
          `and to fill up only where you say or where suggested.`,
      estimateNote: electric
        ? 'Range and charge times are estimates: weather, speed, hills and the charger all change them. Charge times assume a fast charger that matches your car’s peak power.'
        : '',
      abrp: electric ? abetterRoutePlannerUrl(stops, settings) : null,
      otherMpg:
        vehicle.kind === 'fuel' && settings.mpg !== vehicle.mpg
          ? { trip: settings.mpg, vehicle: vehicle.mpg }
          : null,
      longLegs: (plan?.longLegs ?? []).map((index) => ({
        index,
        text:
          `Leg ${index + 1}, ${name(index)} to ${name(index + 1)}: ` +
          `${formatDistance(legs![index].distanceMeters)}, longer than your range.`,
      })),
      suggestions: (plan?.suggestions ?? []).map((at) => {
        const far = `about ${formatDistance(at.distanceMeters)} from the start`;
        const text = at.atStop
          ? `${words.verb} at ${name(at.legIndex)}, ${far}, before driving on to ${name(at.legIndex + 1)}.`
          : `${words.verb} ${far}, ${between(at.legIndex)}.`;
        return {
          at,
          where: `at ${formatDistance(at.distanceMeters)}`,
          stop: at.atStop ? { id: stops[at.legIndex].id, name: name(at.legIndex) } : null,
          text: `${text} ${charge(at.remainingMeters)}`.trim(),
        };
      }),
      hasPoints: !!plan?.suggestions.some((at) => !at.atStop),
      stops: fillable.map((stop, i) => {
        const remaining = arrivals.get(i + 1);
        return {
          id: stop.id,
          name: stop.name || `stop ${i + 2}`,
          refuel: !!stop[flag(vehicle.kind)],
          time: remaining === undefined ? '' : charge(remaining),
        };
      }),
    };
  });

  protected readonly status = computed(() => {
    const vehicle = this.vehicles.selected();
    if (!vehicle || !this.store.trip()) return '';
    const { stop } = WORDS[vehicle.kind];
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
        ? `No ${stop} needed.`
        : plan.truncated
          ? `More than ${count} ${stop}s needed; the first ${count} are listed.`
          : `${count} ${stop}${count === 1 ? '' : 's'} suggested.`;
    }
    return `${this.added()} ${found}`.trim();
  });

  protected select(id: string): void {
    this.added.set('');
    this.vehicles.select(id || null);
    const vehicle = this.vehicles.selected();
    if (vehicle?.kind === 'fuel') this.followMpg(vehicle.mpg);
  }

  protected open(vehicle: Vehicle | null): void {
    this.editing.set({ vehicle });
  }

  protected save(draft: VehicleDraft): void {
    const vehicle = this.keep(draft, this.editing()!.vehicle);
    if (vehicle.kind === 'fuel') this.followMpg(vehicle.mpg);
    this.close();
  }

  protected close(): void {
    const button = this.editing()?.vehicle ? '.edit' : '.add';
    this.editing.set(null);
    this.focus(button);
  }

  protected remove({ id, name }: Vehicle): void {
    const link = this.vehicles.links()[id];
    if (this.sync.available && link) {
      this.ask('delete', { id, name, user: this.sync.mayRemove(id) ? link.user : null });
      return;
    }
    this.vehicles.remove(id);
    this.focus('.add');
  }

  protected ask(
    action: 'unlink' | 'delete',
    about: { readonly id: string; readonly name: string; readonly user: string | null },
  ): void {
    this.problem.set('');
    this.question.set({ action, ...about });
    this.asking.set(true);
  }

  protected answer(): void {
    const { action, id, user } = this.question()!;
    this.asking.set(false);
    this.attempt(() => {
      if (action === 'unlink') this.sync.unlink(id, user!);
      else this.sync.delete(id, user);
      // The button that asked is gone.
      this.focus(action === 'unlink' ? '.save-state' : '.add');
    });
  }

  protected saveToAccount(id: string, user: string): void {
    this.problem.set('');
    this.attempt(() => {
      this.sync.link(id, user);
      this.focus('.save-state');
    });
  }

  protected dismiss(id: string): void {
    this.sync.dismiss(id);
    this.noticeRegion().nativeElement.focus();
  }

  private attempt(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.problem.set(describeProblem(error));
    }
  }

  /**
   * Saves the form. Should the vehicle have changed since the form opened, on another device or in
   * another tab, what was typed is saved beside it rather than over it.
   */
  private keep(draft: VehicleDraft, opened: Vehicle | null): Vehicle {
    if (!opened) return this.vehicles.save(draft);
    const now = this.vehicles.vehicles().find(({ id }) => id === opened.id);
    if (now && vehicleContent(now) === vehicleContent(opened)) {
      return this.vehicles.save(draft, opened.id);
    }
    this.problem.set(
      'This vehicle changed while you were editing it, so your version was saved as a new one.',
    );
    return this.vehicles.save({ ...draft, name: deviceCopyName(draft.name) });
  }

  /** The cost estimate follows the vehicle in use, except on a shared trip: there it is asked for. */
  private followMpg(mpg: number): void {
    if (!this.shared()) this.useMpg(mpg);
  }

  protected useMpg(mpg: number): void {
    if (this.store.trip() && this.store.trip()!.settings.mpg !== mpg) {
      this.store.updateSettings({ mpg });
      // The button that did this is gone.
      this.focus('.status', true);
    }
  }

  protected setRefuel(stopId: string, refuel: boolean): void {
    this.added.set('');
    this.store.updateStop(stopId, { [this.flag()]: refuel });
  }

  /** For a suggestion at a stop already on the route. */
  protected fillUpAt(stopId: string, name: string): void {
    this.setRefuel(stopId, true);
    this.added.set(`You now ${this.words().verb.toLowerCase()} at ${name}.`);
    // The list is rebuilt, without this button.
    this.focus('.status');
  }

  protected add({ legIndex, location }: RefuelSuggestion): void {
    const { placeholder } = this.words();
    const init: Pick<Stop, 'name' | 'location' | 'refuel' | 'charge'> = {
      name: placeholder,
      location,
      [this.flag()]: true,
    };
    const stopId = this.store.addStop(init, legIndex + 1);
    this.added.set(`${placeholder} added.`);
    // The list is rebuilt for the new route.
    this.focus('.status');
    void this.name(this.store.trip()!.id, stopId, location, placeholder);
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

  private flag() {
    return flag(this.vehicles.selected()?.kind ?? 'fuel');
  }

  private words() {
    return WORDS[this.vehicles.selected()?.kind ?? 'fuel'];
  }

  private async name(
    tripId: string,
    stopId: string,
    location: LngLat,
    placeholder: string,
  ): Promise<void> {
    const place = await this.geocoding.reverse(location).catch(() => null);
    const trip = this.store.trip();
    const stop = trip?.id === tripId ? trip.stops.find(({ id }) => id === stopId) : undefined;
    // Not if it has since been renamed.
    if (!place || stop?.name !== placeholder) return;
    const name = `${placeholder} near ${place.name}`.slice(0, TRIP_LIMITS.name);
    this.store.updateStop(stopId, { name });
  }
}
