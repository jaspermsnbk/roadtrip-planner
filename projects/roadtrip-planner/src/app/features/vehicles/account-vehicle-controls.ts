import { Component, computed, inject, input, signal } from '@angular/core';
import { Button } from '../../ui/button';
import { Session } from '../account/session';
import { AccountVehicles } from './account-vehicles';

/** The selected vehicle's place in the account, and what the account did that the user must know. */
@Component({
  selector: 'app-account-vehicle-controls',
  imports: [Button],
  host: { class: 'block' },
  template: `
    @if (account.available) {
      <!-- Always present, so that a notice or result is read out when it appears. -->
      <div aria-live="polite">
        @for (notice of account.notices(); track notice.id) {
          <div class="border-surface-500 my-2 flex items-start gap-3 rounded border p-2 text-sm">
            <p class="min-w-0 flex-1 break-words">{{ notice.text }}</p>
            <button
              type="button"
              class="border-surface-500 min-h-8 shrink-0 rounded border px-2"
              [attr.aria-label]="'Dismiss: ' + notice.text"
              (click)="account.dismiss(notice.id)"
            >
              Dismiss
            </button>
          </div>
        }
        <p class="text-sm empty:hidden">{{ result() }}</p>
      </div>
      @if (vehicle(); as vehicle) {
        @if (saving().state !== 'none') {
          <p class="mb-2 text-sm">{{ saving().message }}</p>
          <app-button
            label="Unlink"
            variant="secondary"
            [ariaLabel]="'Unlink ' + vehicle.name + ' from the account'"
            (pressed)="unlink(vehicle.id, vehicle.name)"
          />
        } @else if (session.user()) {
          <app-button
            label="Save to account"
            variant="secondary"
            [ariaLabel]="'Save to account: ' + vehicle.name"
            (pressed)="link(vehicle.id, vehicle.name)"
          />
        }
      }
    }
  `,
})
export class AccountVehicleControls {
  /** The vehicle in use, if any. */
  readonly vehicle = input<{ readonly id: string; readonly name: string } | null>(null);

  protected readonly account = inject(AccountVehicles);
  protected readonly session = inject(Session);
  protected readonly result = signal('');
  protected readonly saving = computed(() => {
    const vehicle = this.vehicle();
    return vehicle ? this.account.status(vehicle.id) : { state: 'none', message: '' };
  });

  protected link(id: string, name: string): Promise<void> {
    return this.attempt(() => this.account.link(id), `${name} is now linked to your account.`);
  }

  protected unlink(id: string, name: string): Promise<void> {
    return this.attempt(
      () => this.account.unlink(id),
      `${name} is no longer linked. It is still in this browser.`,
    );
  }

  private async attempt(action: () => Promise<void>, done: string): Promise<void> {
    try {
      await action();
      this.result.set(done);
    } catch (error) {
      this.result.set(error instanceof Error ? error.message : 'That did not work.');
    }
  }
}
