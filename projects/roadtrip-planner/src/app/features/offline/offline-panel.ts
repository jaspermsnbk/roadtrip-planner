import { Component, computed, DOCUMENT, inject, resource, signal } from '@angular/core';
import { Button } from '../../ui/button';
import { Panel } from '../../ui/panel';
import { RouteState } from '../route-builder/route-state';
import { TripStore } from '../trips/trip-store';
import { CORRIDOR_METERS, MAX_BYTES, OfflineMap } from './offline-map';
import { routeKey } from './route-key';

/** Says what works without a network, and saves the map along the route where that is allowed. */
@Component({
  selector: 'app-offline-panel',
  imports: [Button, Panel],
  host: {
    class: 'block',
    '(window:online)': 'online.set(true)',
    '(window:offline)': 'online.set(false)',
  },
  template: `
    <app-panel heading="Offline">
      <div class="flex flex-col items-start gap-2 text-sm">
        <p aria-live="polite">{{ online() ? '' : 'You are offline.' }}</p>
        <p>
          Without a network you can still read and edit your trips, stops and notes on this device.
          Changes to shared or account trips are sent when you are back online. Searching, new
          routes and places along the route need a network.
        </p>

        @if (basemap.hasValue() && basemap.value() === null) {
          <p>
            The map is not available offline: this site's basemap cannot be saved on your device.
          </p>
        } @else {
          @if (summary(); as text) {
            <p>{{ text }}</p>
          } @else {
            <p>The map is not saved on this device.</p>
          }

          @if (map.progress() !== null) {
            <label class="flex flex-col">
              Saving the map
              <progress max="1" [value]="map.progress()"></progress>
            </label>
            <app-button label="Cancel" variant="secondary" (pressed)="map.cancel()" />
          } @else if (basemap.hasValue()) {
            <p class="text-muted-color">
              Saves the map about {{ corridorKm }} km each side of the route, using at most
              {{ maxMegabytes }} MB. One trip's map is kept at a time.
            </p>
            <app-button
              [label]="savedHere() ? 'Update offline map' : 'Save map for offline'"
              [disabled]="!route.route() || !online()"
              (pressed)="save()"
            />
            @if (!route.route()) {
              <p>Add at least two stops with a route to save its map.</p>
            }
          }
        }

        @if (map.saved() && map.progress() === null) {
          <app-button label="Remove offline map" variant="secondary" (pressed)="map.remove()" />
        }
        @if (map.error(); as error) {
          <p role="alert" class="text-red-700 dark:text-red-300">{{ error }}</p>
        }
      </div>
    </app-panel>
  `,
})
export class OfflinePanel {
  protected readonly map = inject(OfflineMap);
  protected readonly route = inject(RouteState);
  private readonly store = inject(TripStore);
  private readonly window = inject(DOCUMENT).defaultView!;

  protected readonly corridorKm = CORRIDOR_METERS / 1000;
  protected readonly maxMegabytes = MAX_BYTES / (1024 * 1024);
  protected readonly online = signal(this.window.navigator.onLine);
  /** Asked again on coming online, in case it could not be told before. */
  protected readonly basemap = resource({
    params: () => ({ online: this.online() }),
    loader: () => this.map.basemap(),
  });

  private readonly key = computed(() => {
    const trip = this.store.trip();
    return trip
      ? routeKey(
          trip.stops.map((stop) => stop.location),
          trip.settings.roundTrip,
        )
      : '';
  });

  protected readonly savedHere = computed(() => this.map.saved()?.tripId === this.store.trip()?.id);

  protected readonly summary = computed(() => {
    const saved = this.map.saved();
    if (!saved || this.map.progress() !== null) return '';
    const name = saved.tripName || 'an unnamed trip';
    if (!saved.complete) {
      return `Saving the map for ${name} did not finish, so parts of it are missing.`;
    }
    const megabytes = Math.max(1, Math.round(saved.bytes / (1024 * 1024)));
    const date = new Date(saved.savedAt).toLocaleDateString();
    let text = `Map saved for ${name} on ${date} (${megabytes} MB). ${detail(saved.maxZoom)}`;
    if (saved.missing) text += ' Some parts could not be saved.';
    if (!this.savedHere()) text += ' Saving this trip replaces it.';
    else if (saved.routeKey !== this.key()) text += ' The route has changed since: update it.';
    return text;
  });

  protected save(): void {
    const trip = this.store.trip();
    const route = this.route.route();
    if (!trip || !route) return;
    void this.map.save({
      tripId: trip.id,
      tripName: trip.name,
      routeKey: this.key(),
      geometry: route.geometry,
    });
  }
}

function detail(maxZoom: number | null): string {
  if (maxZoom === null || maxZoom < 10) return 'It shows only an overview, without local roads.';
  if (maxZoom < 13) return 'It shows main roads and towns, but not every street.';
  return 'It shows streets along the route.';
}
