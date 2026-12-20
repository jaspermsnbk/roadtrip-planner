import { Component, input } from '@angular/core';

let nextId = 0;

/** A titled side-panel section. */
@Component({
  selector: 'app-panel',
  host: { class: 'block border-b border-surface p-4' },
  template: `
    <section [attr.aria-labelledby]="headingId">
      <h2 [id]="headingId" class="mb-2 text-base font-semibold">{{ heading() }}</h2>
      <ng-content />
    </section>
  `,
})
export class Panel {
  readonly heading = input.required<string>();
  protected readonly headingId = `panel-heading-${nextId++}`;
}
