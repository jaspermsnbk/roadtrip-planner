import { Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../ui/button';
import type { TripSummary } from '../trips/trip-store';
import { AccountSync } from './account-sync';

/** One trip's save state in the account (T42). Saving itself needs nothing from the user. */
@Component({
  selector: 'app-account-trip-controls',
  imports: [Button, RouterLink],
  host: { class: 'block' },
  template: `
    @if (account.available && saving().state !== 'none') {
      <p class="mt-2 mb-2 text-sm">
        {{ saving().message }}
        @if (saving().full) {
          <a routerLink="/account" class="underline">See what your account holds</a>
        }
      </p>
      @if (saving().state === 'conflict') {
        <app-button
          label="Keep both versions"
          [ariaLabel]="'Keep both versions of ' + trip().label"
          (pressed)="keepBoth()"
        />
      }
    }
  `,
})
export class AccountTripControls {
  readonly trip = input.required<TripSummary>();
  /** Tells what was done, after which a button that was pressed may be gone. */
  readonly done = output<string>();
  readonly failed = output<unknown>();

  protected readonly account = inject(AccountSync);
  protected readonly saving = computed(() => this.account.status(this.trip().id));

  protected async keepBoth(): Promise<void> {
    try {
      await this.account.keepBoth(this.trip().id);
      this.done.emit('Kept both versions.');
    } catch (error) {
      this.failed.emit(error);
    }
  }
}
