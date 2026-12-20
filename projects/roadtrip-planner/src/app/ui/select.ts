import { booleanAttribute, Component, input, model, output } from '@angular/core';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

let nextId = 0;

/**
 * A labelled drop-down, built on the native element (accessible as is, and nothing extra in the
 * bundle). Works with `[(value)]` and Signal Forms' `[formField]`.
 */
@Component({
  selector: 'app-select',
  host: { class: 'flex flex-col gap-1' },
  template: `
    <label [for]="inputId" class="text-sm font-medium">{{ label() }}</label>
    <select
      class="bg-surface-0 w-full rounded-md border border-slate-500 p-2"
      [id]="inputId"
      [disabled]="disabled()"
      (change)="onChange($event)"
      (blur)="touch.emit()"
    >
      @for (option of options(); track option.value) {
        <option [value]="option.value" [selected]="option.value === value()">
          {{ option.label }}
        </option>
      }
    </select>
  `,
})
export class Select {
  readonly value = model('');
  readonly label = input.required<string>();
  readonly options = input.required<readonly SelectOption[]>();
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Tells a Signal Forms field it has been touched. */
  readonly touch = output<void>();
  protected readonly inputId = `select-${nextId++}`;

  protected onChange(event: Event): void {
    this.value.set((event.target as HTMLSelectElement).value);
  }
}
