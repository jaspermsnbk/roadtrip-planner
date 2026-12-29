import { booleanAttribute, Component, input, model } from '@angular/core';
import { InputText as OptimusInputText } from '@openng/optimus-ui/inputtext';

/** A labelled single-line text field. Works with `[(value)]` and Signal Forms' `[formField]`. */
@Component({
  selector: 'app-input-text',
  imports: [OptimusInputText],
  host: { class: 'flex flex-col gap-1' },
  template: `
    <label [for]="inputId" class="text-sm font-medium">{{ label() }}</label>
    <input
      pInputText
      [type]="secret() ? 'password' : 'text'"
      [attr.autocomplete]="secret() ? 'off' : null"
      class="w-full"
      [id]="inputId"
      [value]="value()"
      [attr.maxlength]="maxLength() ?? null"
      [attr.aria-invalid]="error() ? true : null"
      [attr.aria-describedby]="error() ? inputId + '-error' : null"
      [invalid]="!!error()"
      [disabled]="disabled()"
      (input)="onInput($event)"
    />
    @if (error()) {
      <p [id]="inputId + '-error'" role="alert" class="text-sm text-red-700">{{ error() }}</p>
    }
  `,
})
export class InputText {
  readonly value = model('');
  readonly label = input.required<string>();
  readonly error = input<string | null>(null);
  readonly maxLength = input<number>();
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Hides what is typed, as for a password or an API key. */
  readonly secret = input(false, { transform: booleanAttribute });
  protected readonly inputId = `input-text-${nextId++}`;

  protected onInput(event: Event): void {
    this.value.set((event.target as HTMLInputElement).value);
  }
}

let nextId = 0;
