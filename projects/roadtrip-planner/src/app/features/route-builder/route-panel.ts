import { Component, computed, ElementRef, inject, viewChild } from '@angular/core';
import { MapContext } from '../../map/map-context';
import { Button } from '../../ui/button';
import { Panel } from '../../ui/panel';
import { Toggle } from '../../ui/toggle';
import { TripStore } from '../trips/trip-store';
import { formatDistance, formatDuration } from './format';
import { RouteState } from './route-state';
import { StopAdder } from './stop-adder';
import { StopList } from './stop-list';
import { StopSearch } from './stop-search';

/** Planner slot: builds the route. */
@Component({
  selector: 'app-route-panel',
  imports: [Button, Panel, StopList, StopSearch, Toggle],
  template: `
    <app-panel heading="Route">
      @if (store.trip(); as trip) {
        <div class="flex flex-col gap-3">
          <app-stop-search #search />
          <app-button
            label="Add stop at map center"
            variant="secondary"
            [disabled]="!map.map()"
            (pressed)="addAtCenter()"
          />
          <app-toggle
            label="Round trip (return to the start)"
            [checked]="trip.settings.roundTrip"
            (checkedChange)="store.updateSettings({ roundTrip: $event })"
          />
          <app-stop-list (emptied)="focusSearch()" />
          <div role="status" class="text-sm">
            @switch (state.status()) {
              @case ('loading') {
                Calculating route…
              }
              @case ('ready') {
                @if (totals(); as totals) {
                  <span class="font-semibold">Total: {{ totals }}</span>
                }
              }
              @case ('idle') {
                Add at least two stops to see a route.
              }
            }
          </div>
          @if (state.error(); as error) {
            <div role="alert" class="flex flex-col items-start gap-2 text-sm text-red-700">
              <p>{{ error }}</p>
              <app-button label="Try again" variant="secondary" (pressed)="state.retry()" />
            </div>
          }
        </div>
      } @else {
        <p class="text-muted-color text-sm">
          {{ store.error() ? 'Stops are not available.' : 'Loading…' }}
        </p>
      }
    </app-panel>
  `,
})
export class RoutePanel {
  protected readonly store = inject(TripStore);
  protected readonly state = inject(RouteState);
  protected readonly map = inject(MapContext);
  private readonly adder = inject(StopAdder);
  private readonly search = viewChild('search', { read: ElementRef<HTMLElement> });

  protected readonly totals = computed(() => {
    const route = this.state.route();
    if (!route) return '';
    const tolls = route.hasTolls ? ', includes tolls' : '';
    return `${formatDistance(route.distanceMeters)}, ${formatDuration(route.durationSeconds)}${tolls}`;
  });

  protected addAtCenter(): void {
    const map = this.map.map();
    if (map) void this.adder.addAt(map.getCenter());
  }

  protected focusSearch(): void {
    this.search()?.nativeElement.querySelector('input')?.focus();
  }
}
