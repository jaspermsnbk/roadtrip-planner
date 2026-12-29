import { Component, ElementRef, effect, input, model, viewChild } from '@angular/core';

let nextId = 0;

/**
 * A modal dialog. Focus moves into it, stays there, returns to the opener on close, and Escape
 * closes it. Built on the native element: Optimus' dialog adds about 11 kB to the initial bundle.
 */
@Component({
  selector: 'app-dialog',
  template: `
    <dialog
      #dialog
      class="bg-surface-0 text-color m-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg p-4 shadow-xl backdrop:bg-black/50"
      [attr.aria-labelledby]="headingId"
      (close)="visible.set(false)"
    >
      <h2 [id]="headingId" class="mb-3 text-lg font-semibold">{{ header() }}</h2>
      <ng-content />
    </dialog>
  `,
})
export class Dialog {
  readonly visible = model(false);
  readonly header = input.required<string>();
  protected readonly headingId = `dialog-heading-${nextId++}`;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    effect(() => {
      const dialog = this.dialog().nativeElement;
      if (this.visible() === dialog.open) return;
      if (dialog.open) dialog.close();
      else {
        dialog.showModal();
        // Start in the first field, or in what is marked `data-autofocus` (a field or a button).
        // Optimus buttons all carry `autofocus`, which would win.
        const marked = dialog.querySelector<HTMLElement>('[data-autofocus]');
        const target = marked?.matches('button, input, select, textarea')
          ? marked
          : (marked?.querySelector<HTMLElement>('button, input, select, textarea') ??
            dialog.querySelector<HTMLElement>('input, select, textarea'));
        target?.focus();
      }
    });
  }
}
