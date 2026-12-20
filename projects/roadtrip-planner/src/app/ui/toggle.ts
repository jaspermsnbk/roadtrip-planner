import { booleanAttribute, Component, input, model, output } from '@angular/core';

/** An on/off switch with a visible label. Works with `[(checked)]` and Signal Forms' `[formField]`. */
@Component({
  selector: 'app-toggle',
  host: { class: 'block' },
  template: `
    <label class="flex min-h-6 items-center gap-2 text-sm font-medium">
      <input
        type="checkbox"
        role="switch"
        class="checked:bg-primary relative h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-slate-500 before:absolute before:top-1 before:left-1 before:size-4 before:rounded-full before:bg-white before:transition-transform checked:before:translate-x-4 disabled:cursor-default disabled:opacity-60 motion-reduce:before:transition-none"
        [checked]="checked()"
        [disabled]="disabled()"
        (change)="onChange($event)"
        (blur)="touch.emit()"
      />
      <span class="min-w-0 wrap-anywhere">{{ label() }}</span>
    </label>
  `,
})
export class Toggle {
  readonly checked = model(false);
  readonly label = input.required<string>();
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Tells a Signal Forms field it has been touched. */
  readonly touch = output<void>();

  protected onChange(event: Event): void {
    this.checked.set((event.target as HTMLInputElement).checked);
  }
}
