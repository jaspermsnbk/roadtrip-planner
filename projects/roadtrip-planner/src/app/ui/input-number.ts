import {
  booleanAttribute,
  Component,
  effect,
  ElementRef,
  input,
  model,
  output,
  viewChild,
} from '@angular/core';
import { InputText as OptimusInputText } from '@openng/optimus-ui/inputtext';

let nextId = 0;

/**
 * A labelled number field; an empty or unfinished entry is null. Works with `[(value)]` and Signal
 * Forms' `[formField]`. `min` and `max` are hints: validate them in the form.
 */
@Component({
  selector: 'app-input-number',
  imports: [OptimusInputText],
  host: { class: 'flex flex-col gap-1' },
  template: `
    <label [for]="inputId" class="text-sm font-medium">{{ label() }}</label>
    <input
      #field
      pInputText
      type="number"
      inputmode="decimal"
      class="w-full"
      [id]="inputId"
      [attr.min]="min() ?? null"
      [attr.max]="max() ?? null"
      [attr.step]="step()"
      [attr.aria-invalid]="error() ? true : null"
      [attr.aria-describedby]="error() ? inputId + '-error' : null"
      [invalid]="!!error()"
      [disabled]="disabled()"
      (input)="onInput()"
      (blur)="touch.emit()"
    />
    @if (error()) {
      <p [id]="inputId + '-error'" role="alert" class="text-sm text-red-700">{{ error() }}</p>
    }
  `,
})
export class InputNumber {
  readonly value = model<number | null>(null);
  readonly label = input.required<string>();
  readonly min = input<number>();
  readonly max = input<number>();
  readonly step = input<number | 'any'>('any');
  readonly error = input<string | null>(null);
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Tells a Signal Forms field it has been touched. */
  readonly touch = output<void>();
  protected readonly inputId = `input-number-${nextId++}`;
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  constructor() {
    // Not a template binding: rewriting the field would erase an entry such as "1." mid-typing.
    effect(() => {
      const field = this.field().nativeElement;
      const value = this.value();
      if (value === null) {
        if (!field.validity.badInput) field.value = '';
      } else if (field.valueAsNumber !== value) {
        field.value = String(value);
      }
    });
  }

  protected onInput(): void {
    const value = this.field().nativeElement.valueAsNumber;
    this.value.set(Number.isNaN(value) ? null : value);
  }
}
