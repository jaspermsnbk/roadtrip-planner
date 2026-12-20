import { booleanAttribute, Component, input, model, output } from '@angular/core';
import { InputText as OptimusInputText } from '@openng/optimus-ui/inputtext';

let nextId = 0;

/**
 * A labelled time of day, `HH:MM` on a 24-hour clock whatever the browser shows; an empty or
 * unfinished entry is ''. Works with `[(value)]` and Signal Forms' `[formField]`.
 */
@Component({
  selector: 'app-time-input',
  imports: [OptimusInputText],
  host: { class: 'flex flex-col gap-1' },
  template: `
    <label [for]="inputId" class="text-sm font-medium">{{ label() }}</label>
    <input
      pInputText
      type="time"
      class="w-full"
      [id]="inputId"
      [value]="value()"
      [attr.aria-invalid]="error() ? true : null"
      [attr.aria-describedby]="error() ? inputId + '-error' : null"
      [invalid]="!!error()"
      [disabled]="disabled()"
      (input)="onInput($event)"
      (blur)="touch.emit()"
    />
    @if (error()) {
      <p [id]="inputId + '-error'" role="alert" class="text-sm text-red-700">{{ error() }}</p>
    }
  `,
})
export class TimeInput {
  readonly value = model('');
  readonly label = input.required<string>();
  readonly error = input<string | null>(null);
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Tells a Signal Forms field it has been touched. */
  readonly touch = output<void>();
  protected readonly inputId = `time-input-${nextId++}`;

  protected onInput(event: Event): void {
    this.value.set((event.target as HTMLInputElement).value);
  }
}
