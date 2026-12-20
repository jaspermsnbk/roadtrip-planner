import { Component, computed, inject, resource, signal, untracked } from '@angular/core';
import { ProviderError, type Place } from '@roadtrip/core';
import { delay } from '../../providers/delay';
import { GEOCODING_PROVIDER } from '../../providers/geocoding.provider';
import { Autocomplete } from '../../ui/autocomplete';
import { TripStore } from '../trips/trip-store';
import { StopAdder } from './stop-adder';

export const SEARCH_DEBOUNCE_MS = 300;
const MIN_QUERY_LENGTH = 2;

@Component({
  selector: 'app-stop-search',
  imports: [Autocomplete],
  host: { class: 'block' },
  template: `
    <app-autocomplete
      label="Add a stop by name"
      [(query)]="query"
      [options]="places()"
      [optionLabel]="label"
      [status]="status()"
      (selected)="add($event)"
    />
  `,
})
export class StopSearch {
  private readonly store = inject(TripStore);
  private readonly geocoding = inject(GEOCODING_PROVIDER);
  private readonly adder = inject(StopAdder);

  protected readonly query = signal('');
  private readonly added = signal('');

  private readonly results = resource({
    params: () => {
      const text = this.query().trim();
      return text.length >= MIN_QUERY_LENGTH ? text : undefined;
    },
    loader: async ({ params: text, abortSignal }) => {
      await delay(SEARCH_DEBOUNCE_MS, abortSignal);
      const near = untracked(this.store.trip)?.stops.at(-1)?.location;
      return this.geocoding.search({ text, near }, { signal: abortSignal });
    },
  });

  protected readonly places = computed(() => (this.results.hasValue() ? this.results.value() : []));

  protected readonly status = computed(() => {
    const error = this.results.error();
    if (error) {
      return error instanceof ProviderError && error.code === 'rate-limited'
        ? 'Search is busy. Wait a moment, then keep typing.'
        : 'Search is unavailable. You can still add stops on the map.';
    }
    if (this.results.isLoading()) return 'Searching…';
    if (!this.results.hasValue()) return this.added();
    const count = this.places().length;
    if (!count) return 'No places found.';
    return count === 1 ? '1 place found.' : `${count} places found.`;
  });

  protected readonly label = (place: Place) => place.label;

  protected add(place: Place): void {
    this.adder.addPlace(place);
    this.query.set('');
    this.added.set(`Added ${place.name}.`);
  }
}
