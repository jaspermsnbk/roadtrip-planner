import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { CHARGER_TYPES, type ChargerType, type PoiCategory } from '@roadtrip/core';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { InputNumber } from '../../ui/input-number';
import { Panel } from '../../ui/panel';
import { Select } from '../../ui/select';
import { RouteState } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';
import { CATEGORY_LABELS, CHARGER_LABELS, PRACTICAL, SIGHTS } from './discovery';
import { DiscoveryResult } from './discovery-result';
import { DiscoveryState } from './discovery-state';
import { LodgingLinks } from './lodging-links';

/** Planner slot: finds places along the route. */
@Component({
  selector: 'app-discovery-panel',
  imports: [Button, Checkbox, DiscoveryResult, InputNumber, LodgingLinks, Panel, Select],
  template: `
    <app-panel heading="Along the way">
      <div class="flex flex-col gap-3">
        @for (group of groups; track group.legend) {
          <fieldset>
            <legend class="mb-1 text-sm font-medium">{{ group.legend }}</legend>
            <div class="grid grid-cols-2 gap-1">
              @for (category of group.categories; track category) {
                <app-checkbox
                  [label]="labels[category]"
                  [checked]="state.categories().includes(category)"
                  (checkedChange)="toggle(category, $event)"
                />
              }
            </div>
          </fieldset>
        }
        @if (state.categories().includes('charging')) {
          <fieldset>
            <legend class="mb-1 text-sm font-medium">Charger types</legend>
            <p class="text-muted-color mb-1 text-xs">
              With none ticked, every type is shown. Listings come from OpenStreetMap and can be
              incomplete or out of date.
            </p>
            <div class="grid grid-cols-2 gap-1">
              @for (type of chargerTypes; track type) {
                <app-checkbox
                  [label]="chargerLabels[type]"
                  [checked]="state.chargerTypes().includes(type)"
                  (checkedChange)="toggleCharger(type, $event)"
                />
              }
            </div>
            @if (state.chargerTypes().length) {
              <app-checkbox
                class="mt-1"
                label="Also chargers with no type listed"
                [(checked)]="state.unlistedChargers"
              />
            }
          </fieldset>
        }
        <app-select label="Search within" [options]="buffers" [(value)]="state.bufferMiles" />
        @if (store.trip(); as trip) {
          <app-input-number
            label="Max detour (minutes)"
            [min]="0"
            [max]="1440"
            [step]="1"
            [value]="trip.settings.maxDetourMinutes"
            [error]="detourError()"
            (valueChange)="setMaxDetour($event)"
          />
        }
        @if (sectionOptions().length > 1) {
          <app-select
            label="Part of the route"
            [options]="sectionOptions()"
            [value]="'' + state.section()"
            (valueChange)="state.section.set(+$event)"
          />
        }
        <app-button
          label="Search along route"
          [disabled]="!state.sections().length || !state.categories().length"
          (pressed)="state.find()"
        />
        @if (routes.status() === 'idle') {
          <p class="text-muted-color text-sm">Add at least two stops to search along the route.</p>
        }
        <p role="status" class="text-sm">{{ summary() }}</p>
        @if (state.error(); as error) {
          <p role="alert" class="text-sm text-red-700">{{ error }}</p>
        }
        <!-- Always present, so that what appears in it is read out. -->
        <div aria-live="polite" class="notices flex flex-col gap-3 text-sm empty:-mt-3">
          @if (state.status() === 'done') {
            @if (state.routeChanged()) {
              <p>The route has changed. Search again to cover it.</p>
            }
            @if (state.incomplete()) {
              <p>Part of the route could not be searched. Search again to try the whole of it.</p>
            }
            @if (state.filteredOut(); as hidden) {
              <p>Chargers hidden by the charger type filter: {{ hidden }}.</p>
            }
            @if (truncatedNotice(); as notice) {
              <p>{{ notice }}</p>
            }
            @if (state.unsearched().length) {
              <p>Search again to include the categories you added.</p>
            }
          }
        </div>
        @if (state.status() === 'done') {
          @if (state.timingError()) {
            <div role="alert" class="flex flex-col items-start gap-2 text-sm text-red-700">
              <p>Detour times are not available. Check the routing service.</p>
              <app-button
                label="Retry detour times"
                variant="secondary"
                (pressed)="state.retryTiming()"
              />
            </div>
          }
          @if (state.results().length) {
            <ul #list tabindex="-1" aria-label="Places along the route" class="flex flex-col">
              @for (result of state.results(); track result.poi.id) {
                <li app-discovery-result [result]="result"></li>
              }
            </ul>
          }
          @if (state.hasMore()) {
            <app-button label="Show more places" variant="secondary" (pressed)="showMore()" />
          }
        }
        <app-lodging-links />
      </div>
    </app-panel>
  `,
})
export class DiscoveryPanel {
  protected readonly state = inject(DiscoveryState);
  protected readonly store = inject(TripStore);
  protected readonly routes = inject(RouteState);

  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  protected readonly labels = CATEGORY_LABELS;
  protected readonly groups = [
    { legend: 'Sights', categories: SIGHTS },
    { legend: 'Practical stops', categories: PRACTICAL },
  ];
  protected readonly chargerTypes = CHARGER_TYPES;
  protected readonly chargerLabels = CHARGER_LABELS;
  protected readonly buffers = ['1', '3', '10'].map((value) => ({
    value,
    label: `${value} mi of the route`,
  }));
  protected readonly sectionOptions = computed(() =>
    this.state.sections().map(({ label }, i) => ({ value: String(i), label })),
  );
  protected readonly detourError = signal<string | null>(null);

  protected readonly truncatedNotice = computed(() => {
    const names = this.state.truncated().map((category) => CATEGORY_LABELS[category]);
    if (!names.length) return '';
    const advice =
      this.state.searchedMiles() > 1
        ? 'Choose a shorter distance under "Search within" and search again.'
        : 'This is already the narrowest search: use a map app to find the rest.';
    return `Too many places to list them all. Incomplete: ${names.join(', ')}. ${advice}`;
  });

  protected readonly summary = computed(() => {
    switch (this.state.status()) {
      case 'loading':
        return 'Searching…';
      case 'done': {
        if (this.state.timingCount()) return 'Checking detour times…';
        const count = this.state.results().length;
        const far = this.state.tooFar();
        const left = far > 0 ? ` ${far} left out: the detour is too long.` : '';
        const places = `${count} ${count === 1 ? 'place' : 'places'}`;
        const found = this.state.hasMore()
          ? `${places} shown. More are available.`
          : `${places} found.`;
        return found + left;
      }
      default:
        return '';
    }
  });

  /** The button goes once there is no more: focus moves to the list rather than being lost. */
  protected showMore(): void {
    this.state.showMore();
    if (!this.state.hasMore()) this.list()?.nativeElement.focus();
  }

  protected toggle(category: PoiCategory, checked: boolean): void {
    this.state.categories.update((categories) =>
      checked ? [...categories, category] : categories.filter((other) => other !== category),
    );
  }

  protected toggleCharger(type: ChargerType, checked: boolean): void {
    this.state.chargerTypes.update((types) =>
      checked ? [...types, type] : types.filter((other) => other !== type),
    );
  }

  protected setMaxDetour(minutes: number | null): void {
    const valid = minutes !== null && Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440;
    this.detourError.set(valid ? null : 'Enter whole minutes from 0 to 1440.');
    if (valid) this.store.updateSettings({ maxDetourMinutes: minutes });
  }
}
