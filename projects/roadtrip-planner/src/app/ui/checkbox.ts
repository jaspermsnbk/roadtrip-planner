import { booleanAttribute, Component, input, model, output } from '@angular/core';

/** A labelled native checkbox. Works with `[(checked)]` and Signal Forms' `[formField]`. */
@Component({
  selector: 'app-checkbox',
  host: { class: 'block' },
  template: `
    <label class="flex min-h-6 cursor-pointer items-center gap-2 text-sm">
      <input
        type="checkbox"
        class="accent-primary size-5 shrink-0 cursor-pointer"
        [checked]="checked()"
        [disabled]="disabled()"
        (change)="onChange($event)"
        (blur)="touch.emit()"
      />
      {{ label() }}
    </label>
  `,
})
export class Checkbox {
  readonly checked = model(false);
  readonly label = input.required<string>();
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Tells a Signal Forms field it has been touched. */
  readonly touch = output<void>();

  protected onChange(event: Event): void {
    this.checked.set((event.target as HTMLInputElement).checked);
  }
}
