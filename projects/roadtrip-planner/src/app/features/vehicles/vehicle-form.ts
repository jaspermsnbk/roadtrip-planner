import {
  afterNextRender,
  Component,
  ElementRef,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import {
  form,
  FormField,
  hidden,
  max,
  maxLength,
  min,
  required,
  validate,
} from '@angular/forms/signals';
import {
  CHARGER_TYPES,
  VEHICLE_LIMITS,
  type ChargerType,
  type Vehicle,
  type VehicleDraft,
} from '@roadtrip/core';
import { Checkbox } from '../../ui/checkbox';
import { InputNumber } from '../../ui/input-number';
import { InputText } from '../../ui/input-text';
import { Select } from '../../ui/select';
import { CHARGER_LABELS } from '../discovery/discovery';

interface Model {
  kind: string;
  name: string;
  mpg: number | null;
  tankGallons: number | null;
  rangeMiles: number | null;
  batteryKwh: number | null;
  maxChargeKw: number | null;
  connectors: Record<ChargerType, boolean>;
}

/** Adds or edits one vehicle. */
@Component({
  selector: 'app-vehicle-form',
  imports: [Checkbox, FormField, InputNumber, InputText, Select],
  template: `
    <form
      class="flex flex-col gap-2"
      novalidate
      [attr.aria-label]="title()"
      (submit)="submit($event)"
    >
      <h3 class="font-semibold">{{ title() }}</h3>
      @if (!vehicle()) {
        <app-select label="Vehicle type" [options]="kinds" [formField]="fields.kind" />
      }
      <app-input-text
        label="Vehicle name"
        [formField]="fields.name"
        [error]="error(fields.name())"
      />
      @if (model().kind === 'electric') {
        <app-input-number
          label="Range on a full battery (miles)"
          [formField]="fields.rangeMiles"
          [error]="error(fields.rangeMiles())"
        />
        <app-input-number
          label="Usable battery (kWh)"
          [formField]="fields.batteryKwh"
          [error]="error(fields.batteryKwh())"
        />
        <app-input-number
          label="Peak charging power (kW)"
          [formField]="fields.maxChargeKw"
          [error]="error(fields.maxChargeKw())"
        />
        <fieldset class="connectors">
          <legend class="mb-1 font-medium">Connectors your car can use</legend>
          <div class="grid grid-cols-2 gap-1">
            @for (type of types; track type) {
              <app-checkbox [label]="labels[type]" [formField]="fields.connectors[type]" />
            }
          </div>
          <p role="alert" class="text-red-700 empty:hidden">{{ error(fields.connectors()) }}</p>
        </fieldset>
      } @else {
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
      }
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
  protected readonly kinds = [
    { value: 'fuel', label: 'Gas or diesel' },
    { value: 'electric', label: 'Electric' },
  ];
  protected readonly types = CHARGER_TYPES;
  protected readonly labels = CHARGER_LABELS;
  protected readonly model = linkedSignal<Model>(() => {
    const vehicle = this.vehicle();
    const fuel = vehicle?.kind === 'fuel' ? vehicle : null;
    const electric = vehicle?.kind === 'electric' ? vehicle : null;
    return {
      kind: vehicle?.kind ?? 'fuel',
      name: vehicle?.name ?? '',
      mpg: fuel?.mpg ?? null,
      tankGallons: fuel?.tankGallons ?? null,
      rangeMiles: electric?.rangeMiles ?? null,
      batteryKwh: electric?.batteryKwh ?? null,
      maxChargeKw: electric?.maxChargeKw ?? null,
      connectors: Object.fromEntries(
        CHARGER_TYPES.map((type) => [type, !!electric?.connectors.includes(type)]),
      ) as Record<ChargerType, boolean>,
    };
  });

  protected readonly fields = form(this.model, (path) => {
    const L = VEHICLE_LIMITS;
    const name = 'Enter a name.';
    required(path.name, { message: name });
    validate(path.name, ({ value }) => (value().trim() ? null : { kind: 'blank', message: name }));
    maxLength(path.name, L.name);
    const numbers = [
      ['fuel', path.mpg, L.minMpg, L.maxMpg],
      ['fuel', path.tankGallons, L.minTankGallons, L.maxTankGallons],
      ['electric', path.rangeMiles, L.minRangeMiles, L.maxRangeMiles],
      ['electric', path.batteryKwh, L.minBatteryKwh, L.maxBatteryKwh],
      ['electric', path.maxChargeKw, L.minChargeKw, L.maxChargeKw],
    ] as const;
    for (const [kind, field, low, high] of numbers) {
      const message = `Enter a number from ${low} to ${high}.`;
      // The other kind's fields are not checked.
      hidden(field, { when: ({ valueOf }) => valueOf(path.kind) !== kind });
      required(field, { message });
      min(field, low, { message });
      max(field, high, { message });
    }
    hidden(path.connectors, { when: ({ valueOf }) => valueOf(path.kind) !== 'electric' });
    validate(path.connectors, ({ value }) =>
      Object.values(value()).includes(true)
        ? null
        : { kind: 'none', message: 'Tick at least one connector.' },
    );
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
    if (this.fields().invalid()) {
      // To the first field that is wrong, once it says so.
      setTimeout(() =>
        this.element
          .querySelector<HTMLElement>(
            'input[aria-invalid="true"], .connectors:has([role="alert"]:not(:empty)) input',
          )
          ?.focus(),
      );
      return;
    }
    const model = this.model();
    const name = model.name.trim();
    this.saved.emit(
      model.kind === 'electric'
        ? {
            kind: 'electric',
            name,
            rangeMiles: model.rangeMiles!,
            batteryKwh: model.batteryKwh!,
            maxChargeKw: model.maxChargeKw!,
            connectors: CHARGER_TYPES.filter((type) => model.connectors[type]),
          }
        : { kind: 'fuel', name, mpg: model.mpg!, tankGallons: model.tankGallons! },
    );
  }
}
