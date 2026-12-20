import { Component, computed, input, linkedSignal, model, output, signal } from '@angular/core';
import { InputText as OptimusInputText } from '@openng/optimus-ui/inputtext';

let nextId = 0;

/**
 * A search field with a list of suggestions (the ARIA combobox pattern). The owner watches
 * `query`, fetches `options` and reports progress or problems in `status`, which is announced.
 */
@Component({
  selector: 'app-autocomplete',
  imports: [OptimusInputText],
  host: { class: 'flex flex-col gap-1' },
  template: `
    <label [for]="inputId" class="text-sm font-medium">{{ label() }}</label>
    <input
      pInputText
      type="text"
      role="combobox"
      autocomplete="off"
      aria-autocomplete="list"
      class="w-full"
      [id]="inputId"
      [value]="query()"
      [attr.aria-expanded]="expanded()"
      [attr.aria-controls]="inputId + '-list'"
      [attr.aria-activedescendant]="activeId()"
      (input)="onInput($event)"
      (keydown)="onKeydown($event)"
      (focus)="open.set(true)"
      (blur)="open.set(false)"
    />
    <ul
      role="listbox"
      class="border-surface max-h-60 overflow-y-auto rounded-md border"
      [id]="inputId + '-list'"
      [attr.aria-label]="label()"
      [hidden]="!expanded()"
    >
      @for (option of options(); track $index) {
        <!-- Keys are handled on the input, which keeps focus. -->
        <li
          role="option"
          class="cursor-pointer p-2 text-sm"
          [id]="inputId + '-option-' + $index"
          [class.bg-primary]="$index === active()"
          [class.text-primary-contrast]="$index === active()"
          [attr.aria-selected]="$index === active()"
          (mousedown)="$event.preventDefault()"
          (click)="choose(option)"
        >
          {{ optionLabel()(option) }}
        </li>
      }
    </ul>
    <p role="status" class="text-muted-color text-sm">{{ status() }}</p>
  `,
})
export class Autocomplete<T> {
  readonly query = model('');
  readonly label = input.required<string>();
  readonly options = input<readonly T[]>([]);
  readonly optionLabel = input<(option: T) => string>(String);
  readonly status = input('');
  readonly selected = output<T>();

  protected readonly inputId = `autocomplete-${nextId++}`;
  protected readonly open = signal(false);
  protected readonly active = linkedSignal({ source: this.options, computation: () => -1 });
  protected readonly expanded = computed(() => this.open() && this.options().length > 0);
  protected readonly activeId = computed(() =>
    this.expanded() && this.active() >= 0 ? `${this.inputId}-option-${this.active()}` : null,
  );

  protected onInput(event: Event): void {
    this.open.set(true);
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const count = this.options().length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.open.set(true);
      if (!count) return;
      const down = event.key === 'ArrowDown';
      const from = this.active() < 0 && !down ? 0 : this.active();
      this.active.set((from + (down ? 1 : -1) + count) % count);
      this.scrollToActive();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (this.expanded()) this.choose(this.options()[Math.max(this.active(), 0)]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (this.expanded()) this.open.set(false);
      else this.query.set('');
    }
  }

  protected choose(option: T): void {
    this.open.set(false);
    this.selected.emit(option);
  }

  private scrollToActive(): void {
    const id = `${this.inputId}-option-${this.active()}`;
    document.getElementById(id)?.scrollIntoView?.({ block: 'nearest' });
  }
}
