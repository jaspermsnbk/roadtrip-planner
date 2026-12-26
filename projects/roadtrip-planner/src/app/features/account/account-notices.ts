import { Component, ElementRef, inject, viewChild } from '@angular/core';
import { AccountSync } from './account-sync';

/** What saving to the account did that the user has to know, until dismissed. */
@Component({
  selector: 'app-account-notices',
  host: { class: 'block' },
  template: `
    <!-- Always present, so that a notice is read out when it appears. -->
    <div #region aria-live="polite" tabindex="-1">
      @for (notice of account.notices(); track notice.id) {
        <div class="border-surface-500 my-2 flex items-start gap-3 rounded border p-2 text-sm">
          <p class="min-w-0 flex-1 break-words">{{ notice.text }}</p>
          <button
            type="button"
            class="border-surface-500 min-h-8 shrink-0 rounded border px-2"
            [attr.aria-label]="'Dismiss: ' + notice.text"
            (click)="dismiss(notice.id)"
          >
            Dismiss
          </button>
        </div>
      }
    </div>
  `,
})
export class AccountNotices {
  protected readonly account = inject(AccountSync);
  private readonly region = viewChild.required<ElementRef<HTMLElement>>('region');

  protected dismiss(id: string): void {
    this.account.dismiss(id);
    // The button goes away with its notice: keep the keyboard where it was.
    this.region().nativeElement.focus();
  }
}
