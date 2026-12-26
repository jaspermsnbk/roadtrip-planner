import { Component, computed, inject, input, output, signal } from '@angular/core';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Dialog } from '../../ui/dialog';
import type { TripSummary } from '../trips/trip-store';
import { AccountSync } from './account-sync';
import { Session } from './session';

/** One saved trip's place in the account: whether it is there, and linking or unlinking it. */
@Component({
  selector: 'app-account-trip-controls',
  imports: [Button, Checkbox, Dialog],
  host: { class: 'block' },
  template: `
    @if (account.available) {
      @if (saving().state !== 'none') {
        <p class="mt-2 mb-2 text-sm">{{ saving().message }}</p>
        <div class="flex flex-wrap gap-2">
          @if (saving().state === 'conflict') {
            <app-button
              label="Keep both versions"
              [ariaLabel]="'Keep both versions of ' + trip().label"
              (pressed)="keepBoth()"
            />
          }
          <app-button
            label="Unlink"
            variant="secondary"
            [ariaLabel]="'Unlink ' + trip().label + ' from the account'"
            (pressed)="startUnlink()"
          />
        </div>
      } @else if (session.user()) {
        @if (account.alsoInAccount(trip().id)) {
          <p class="mt-2 text-sm">Your account also has a copy of this trip, not linked to it.</p>
        }
        <div class="mt-2">
          <app-button
            label="Save to account"
            variant="secondary"
            [ariaLabel]="'Save to account: ' + trip().label"
            (pressed)="link()"
          />
        </div>
      }
    }

    <app-dialog header="Unlink trip?" [(visible)]="unlinking">
      <p class="mb-3 break-words">
        “{{ trip().label }}” stays in this browser, and its changes will no longer be saved to the
        account.
      </p>
      @if (account.canRemove(trip().id)) {
        <app-checkbox class="mb-3" label="Also remove it from your account" [(checked)]="remove" />
        <p class="mb-3 text-sm">
          {{
            remove()
              ? 'Your other devices keep the copies they already have, no longer linked.'
              : 'The account keeps the copy it has now.'
          }}
        </p>
      } @else {
        <p class="mb-3 text-sm">A copy already in an account stays there.</p>
      }
      <div class="flex justify-end gap-2">
        <app-button label="Cancel" variant="secondary" (pressed)="unlinking.set(false)" />
        <app-button label="Unlink trip" (pressed)="unlink()" />
      </div>
    </app-dialog>
  `,
})
export class AccountTripControls {
  readonly trip = input.required<TripSummary>();
  /** Tells what was done, after which a button that was pressed may be gone. */
  readonly done = output<string>();
  readonly failed = output<unknown>();

  protected readonly account = inject(AccountSync);
  protected readonly session = inject(Session);
  protected readonly saving = computed(() => this.account.status(this.trip().id));
  protected readonly unlinking = signal(false);
  protected readonly remove = signal(false);
  private seenRevision: string | undefined;

  protected link(): Promise<void> {
    const { id, name } = this.trip();
    return this.attempt(async () => {
      await this.account.link(id);
      return `${name} is now linked to your account.`;
    });
  }

  protected keepBoth(): Promise<void> {
    return this.attempt(async () => {
      await this.account.keepBoth(this.trip().id);
      return 'Kept both versions.';
    });
  }

  protected startUnlink(): void {
    this.remove.set(false);
    this.seenRevision = this.account.revisionOf(this.trip().id);
    this.unlinking.set(true);
  }

  protected unlink(): Promise<void> {
    const { id, name } = this.trip();
    const remove = this.remove();
    const seen = this.seenRevision;
    this.unlinking.set(false);
    return this.attempt(async () => {
      if (remove) await this.account.removeFromAccount(id, seen);
      else await this.account.unlink(id);
      return remove
        ? `${name} was removed from your account. It is still in this browser.`
        : `${name} is no longer linked. It is still in this browser.`;
    });
  }

  private async attempt(action: () => Promise<string>): Promise<void> {
    try {
      this.done.emit(await action());
    } catch (error) {
      this.failed.emit(error);
    }
  }
}
