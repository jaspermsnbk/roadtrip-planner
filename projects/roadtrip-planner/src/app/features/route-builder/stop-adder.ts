import { inject, Service } from '@angular/core';
import { TRIP_LIMITS, type LngLat, type Place } from '@roadtrip/core';
import { GEOCODING_PROVIDER } from '../../providers/geocoding.provider';
import { TripStore } from '../trips/trip-store';

/**
 * Appends stops picked from search or the map to the open trip. They are not selected: that would
 * scroll the list away from the search field.
 */
@Service()
export class StopAdder {
  private readonly store = inject(TripStore);
  private readonly geocoding = inject(GEOCODING_PROVIDER);

  addPlace({ name, location }: Place): void {
    this.add(name, location);
  }

  /** Adds at once, named by its coordinates until the place's name is found. */
  async addAt({ lng, lat }: LngLat): Promise<void> {
    // The map repeats the world sideways.
    const location = { lng: ((((lng + 180) % 360) + 360) % 360) - 180, lat };
    const placeholder = `${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}`;
    const tripId = this.store.trip()?.id;
    const stopId = this.add(placeholder, location);
    if (!stopId) return;
    const place = await this.geocoding.reverse(location).catch(() => null);
    if (!place || this.store.trip()?.id !== tripId) return;
    const stop = this.store.trip()?.stops.find(({ id }) => id === stopId);
    if (stop?.name === placeholder) {
      this.store.updateStop(stopId, { name: place.name.slice(0, TRIP_LIMITS.name) });
    }
  }

  private add(name: string, location: LngLat): string | null {
    if (!this.store.trip()) return null;
    return this.store.addStop({ name: name.slice(0, TRIP_LIMITS.name), location });
  }
}
