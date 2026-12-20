import { booleanAttribute, Component, inject, input, signal } from '@angular/core';
import { TripDataError, type TripSettings } from '@roadtrip/core';
import { InputNumber } from '../../ui/input-number';
import { TripStore } from '../trips/trip-store';

type Field = 'mpg' | 'fuelPricePerGallon' | 'travelers';

const PROBLEMS: Record<Field, string> = {
  mpg: 'Enter a number above 0, up to 1000.',
  fuelPricePerGallon: 'Enter a price from 0 to 1000, or leave empty.',
  travelers: 'Enter a whole number from 1 to 1000.',
};

/** The inputs of the estimate, saved with the trip as they are typed. */
@Component({
  selector: 'app-cost-settings',
  imports: [InputNumber],
  host: { class: 'flex flex-col gap-2' },
  template: `
    @if (store.trip(); as trip) {
      @if (electric()) {
        <p class="text-muted-color">
          Your vehicle is electric, so fuel economy and fuel price are not used.
        </p>
      } @else {
        <app-input-number
          label="Fuel economy (miles per US gallon)"
          [min]="1"
          [value]="trip.settings.mpg"
          [error]="errors().mpg ?? null"
          (valueChange)="save('mpg', $event)"
        />
        <p class="text-muted-color">
          The starting value of 25 is an assumption, not a sourced figure. Enter your car’s.
        </p>
        <app-input-number
          label="Your fuel price per gallon (optional)"
          [min]="0"
          [value]="trip.settings.fuelPricePerGallon"
          [error]="errors().fuelPricePerGallon ?? null"
          (valueChange)="save('fuelPricePerGallon', $event)"
        />
      }
      <app-input-number
        label="Travelers splitting the cost"
        [min]="1"
        [step]="1"
        [value]="trip.settings.travelers"
        [error]="errors().travelers ?? null"
        (valueChange)="save('travelers', $event)"
      />
    }
  `,
})
export class CostSettings {
  readonly electric = input(false, { transform: booleanAttribute });
  protected readonly store = inject(TripStore);
  protected readonly errors = signal<Partial<Record<Field, string>>>({});

  protected save(field: Field, value: number | null): void {
    let problem: string | undefined;
    // An empty price means "use the estimate"; the other fields must have a value.
    if (value === null && field !== 'fuelPricePerGallon') {
      problem = PROBLEMS[field];
    } else {
      try {
        this.store.updateSettings({ [field]: value } as Partial<TripSettings>);
      } catch (error) {
        if (!(error instanceof TripDataError)) throw error;
        problem = PROBLEMS[field];
      }
    }
    this.errors.update((errors) => ({ ...errors, [field]: problem }));
  }
}
