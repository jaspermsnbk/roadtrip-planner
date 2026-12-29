import { Component, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { Button } from '../../ui/button';
import { describeProblem } from '../trips/messages';
import { AccountSync } from './account-sync';

/** What saving to the account did that the user has to know, until dismissed. */
@Component({
  selector: 'app-account-notices',
  imports: [Button],
  host: { class: 'block' },
  template: `
    @if (account.toAsk().length; as count) {
      <section
        aria-label="Trips in this browser"
        class="border-surface-500 my-2 rounded border p-2"
      >
        <p class="mb-2 text-sm">
          Save {{ count }} {{ count === 1 ? 'trip' : 'trips' }} from this browser to your account?
          Anyone who uses this browser can see them here, so check they are yours.
        </p>
        <div class="flex flex-wrap gap-2">
          <app-button
            [label]="'Save ' + count + (count === 1 ? ' trip' : ' trips')"
            [ariaLabel]="'Save ' + count + (count === 1 ? ' trip' : ' trips') + ' to your account'"
            (pressed)="upload(false)"
          />
          <app-button label="Not now" variant="secondary" (pressed)="decline()" />
        </div>
      </section>
    } @else if (offerLocal() && account.declined().length; as count) {
      <section aria-label="Trips only in this browser" class="my-2 text-sm">
        <p class="mb-2">
          {{ count }} {{ count === 1 ? 'trip is' : 'trips are' }} only in this browser.
        </p>
        <app-button
          label="Save to account"
          variant="secondary"
          [ariaLabel]="'Save ' + count + (count === 1 ? ' trip' : ' trips') + ' to your account'"
          (pressed)="upload(true)"
        />
      </section>
    }
    @if (problem()) {
      <p role="alert" class="mb-2 text-sm text-red-700">{{ problem() }}</p>
    }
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
  /** Offers to save the trips that were declined before. */
  readonly offerLocal = input(false);

  protected readonly account = inject(AccountSync);
  protected readonly problem = signal('');
  private readonly region = viewChild.required<ElementRef<HTMLElement>>('region');

  protected async upload(again: boolean): Promise<void> {
    this.problem.set('');
    try {
      await this.account.upload(again);
    } catch (error) {
      this.problem.set(describeProblem(error));
    }
    this.region().nativeElement.focus();
  }

  protected decline(): void {
    this.account.decline();
    // The button goes away with the question: keep the keyboard where it was.
    this.region().nativeElement.focus();
  }

  protected dismiss(id: string): void {
    this.account.dismiss(id);
    // The button goes away with its notice: keep the keyboard where it was.
    this.region().nativeElement.focus();
  }
}
