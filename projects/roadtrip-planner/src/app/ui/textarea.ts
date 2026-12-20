import { booleanAttribute, Component, input, model, output } from '@angular/core';
import { Textarea as OptimusTextarea } from '@openng/optimus-ui/textarea';

let nextId = 0;

/** A labelled multi-line text field. Works with `[(value)]` and Signal Forms' `[formField]`. */
@Component({
  selector: 'app-textarea',
  imports: [OptimusTextarea],
  host: { class: 'flex flex-col gap-1' },
  template: `
    <label [for]="inputId" class="text-sm font-medium">{{ label() }}</label>
    <textarea
      pTextarea
      class="w-full resize-y"
      [id]="inputId"
      [rows]="rows()"
      [value]="value()"
      [attr.maxlength]="maxLength() ?? null"
      [attr.aria-invalid]="error() ? true : null"
      [attr.aria-describedby]="error() ? inputId + '-error' : null"
      [invalid]="!!error()"
      [disabled]="disabled()"
      (input)="onInput($event)"
      (blur)="touch.emit()"
    ></textarea>
    @if (error()) {
      <p [id]="inputId + '-error'" role="alert" class="text-sm text-red-700">{{ error() }}</p>
    }
  `,
})
export class Textarea {
  readonly value = model('');
  readonly label = input.required<string>();
  readonly rows = input(3);
  readonly error = input<string | null>(null);
  readonly maxLength = input<number>();
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Emitted on blur; tells a Signal Forms field it has been touched. */
  readonly touch = output<void>();
  protected readonly inputId = `textarea-${nextId++}`;

  protected onInput(event: Event): void {
    this.value.set((event.target as HTMLTextAreaElement).value);
  }
}
