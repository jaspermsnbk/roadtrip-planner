import { Component, computed, inject, signal } from '@angular/core';
import type { ProviderErrorCode } from '@roadtrip/core';
import { TrafficKey } from '../../providers/traffic.provider';
import { Button } from '../../ui/button';
import { InputText } from '../../ui/input-text';
import { TripStore } from '../trips/trip-store';
import { TrafficState } from './traffic-state';

const FAILURES: Partial<Record<ProviderErrorCode, string>> = {
  'bad-request':
    'TomTom refused the request. Check your key and its quota, and that the departure date is not in the past.',
  network: 'TomTom could not be reached.',
  timeout: 'TomTom did not answer in time.',
  'rate-limited': "TomTom's request limit was reached.",
};

/** Where the traffic figures come from, and the user's own TomTom key. */
@Component({
  selector: 'app-traffic-settings',
  imports: [Button, InputText],
  host: { class: 'flex flex-col gap-2 text-xs' },
  template: `
    @if (source(); as source) {
      <p class="text-muted-color">{{ source }}</p>
    }
    <details>
      <summary class="min-h-6 cursor-pointer font-medium">Traffic data from TomTom</summary>
      <div class="mt-2 flex flex-col gap-2">
        <p class="text-muted-color">
          Optional. With your own TomTom API key, this browser sends the route and departure times
          to TomTom for its typical traffic, under your account and
          <a
            class="underline"
            href="https://docs.tomtom.com/legal/terms-and-conditions"
            target="_blank"
            rel="noopener noreferrer"
            >TomTom's terms</a
          >. The key is stored only in this browser: it is not in share links, exported files or
          synced trips.
        </p>
        @if (key.key()) {
          <p>A TomTom key is saved in this browser.</p>
          <app-button label="Remove TomTom key" variant="secondary" (pressed)="save('')" />
        } @else {
          <form class="flex flex-col gap-2" (submit)="$event.preventDefault(); save(entry())">
            <app-input-text label="TomTom API key" secret [(value)]="entry" />
            <app-button type="submit" label="Save key" variant="secondary" />
          </form>
        }
        <p aria-live="polite">{{ message() }}</p>
      </div>
    </details>
  `,
})
export class TrafficSettings {
  protected readonly key = inject(TrafficKey);
  private readonly store = inject(TripStore);
  private readonly state = inject(TrafficState);
  protected readonly entry = signal('');
  protected readonly message = signal('');

  protected readonly source = computed(() => {
    const estimate = this.state.traffic()?.estimate;
    if (!estimate) return '';
    const { source, fallback } = estimate;
    const why = !fallback
      ? ''
      : !this.store.trip()?.settings.departureDate
        ? 'Set a departure date to use TomTom. '
        : `${FAILURES[fallback] ?? 'TomTom could not give a figure.'} `;
    const from = this.state.fromTomTom() ? `${source}, © TomTom` : source;
    return `${why}Traffic times are estimated, not live. Source: ${from}.`;
  });

  protected save(value: string): void {
    const stored = this.key.save(value);
    this.entry.set('');
    this.message.set(
      !stored
        ? 'This browser would not store the key; it will be forgotten on reload.'
        : value.trim()
          ? 'Key saved.'
          : 'Key removed.',
    );
  }
}
