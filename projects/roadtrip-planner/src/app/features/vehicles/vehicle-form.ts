import {
  afterNextRender,
  Component,
  ElementRef,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { form, FormField, max, maxLength, min, required, validate } from '@angular/forms/signals';
import { VEHICLE_LIMITS, type Vehicle } from '@roadtrip/core';
import { InputNumber } from '../../ui/input-number';
import { InputText } from '../../ui/input-text';
import type { VehicleDraft } from './vehicle-store';

interface Model {
  name: string;
  mpg: number | null;
  tankGallons: number | null;
}

/** Adds or edits one vehicle. */
@Component({
  selector: 'app-vehicle-form',
  imports: [FormField, InputNumber, InputText],
  template: `
    <form
      class="flex flex-col gap-2"
      novalidate
      [attr.aria-label]="title()"
      (submit)="submit($event)"
    >
      <h3 class="font-semibold">{{ title() }}</h3>
      <app-input-text
        label="Vehicle name"
        [formField]="fields.name"
        [error]="error(fields.name())"
      />
      <app-input-number
        label="Vehicle fuel economy (mpg)"
        [formField]="fields.mpg"
        [error]="error(fields.mpg())"
      />
      <app-input-number
        label="Tank size (US gallons)"
        [formField]="fields.tankGallons"
        [error]="error(fields.tankGallons())"
      />
      <div class="flex gap-2">
        <button
          type="submit"
          class="border-primary bg-primary min-h-8 rounded border px-3 font-medium text-white"
        >
          Save vehicle
        </button>
        <button
          type="button"
          class="border-surface-500 min-h-8 rounded border px-3"
          (click)="cancelled.emit()"
        >
          Cancel
        </button>
      </div>
    </form>
  `,
})
export class VehicleForm {
  /** The vehicle being edited; null for a new one. */
  readonly vehicle = input<Vehicle | null>(null);
  readonly saved = output<VehicleDraft>();
  readonly cancelled = output<void>();

  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly model = linkedSignal<Model>(() => {
    const vehicle = this.vehicle();
    return {
      name: vehicle?.name ?? '',
      mpg: vehicle?.mpg ?? null,
      tankGallons: vehicle?.tankGallons ?? null,
    };
  });

  protected readonly fields = form(this.model, (path) => {
    const L = VEHICLE_LIMITS;
    const name = 'Enter a name.';
    required(path.name, { message: name });
    validate(path.name, ({ value }) => (value().trim() ? null : { kind: 'blank', message: name }));
    maxLength(path.name, L.name);
    const mpg = `Enter a number from ${L.minMpg} to ${L.maxMpg}.`;
    required(path.mpg, { message: mpg });
    min(path.mpg, L.minMpg, { message: mpg });
    max(path.mpg, L.maxMpg, { message: mpg });
    const tank = `Enter a number from ${L.minTankGallons} to ${L.maxTankGallons}.`;
    required(path.tankGallons, { message: tank });
    min(path.tankGallons, L.minTankGallons, { message: tank });
    max(path.tankGallons, L.maxTankGallons, { message: tank });
  });

  protected readonly title = () => (this.vehicle() ? 'Edit vehicle' : 'New vehicle');

  constructor() {
    afterNextRender(() => this.element.querySelector('input')?.focus());
  }

  protected error(state: {
    touched(): boolean;
    errors(): readonly { message?: string }[];
  }): string | null {
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.fields().markAsTouched();
    const { name, mpg, tankGallons } = this.model();
    if (this.fields().invalid()) {
      // To the first field that is wrong, once it says so.
      setTimeout(() =>
        this.element.querySelector<HTMLElement>('input[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    this.saved.emit({ kind: 'fuel', name: name.trim(), mpg: mpg!, tankGallons: tankGallons! });
  }
}
