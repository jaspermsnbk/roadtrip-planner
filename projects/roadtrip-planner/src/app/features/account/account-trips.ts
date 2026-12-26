import { Component, inject, output, signal } from '@angular/core';
import { Button } from '../../ui/button';
import { Dialog } from '../../ui/dialog';
import { AccountSync, type AccountTrip } from './account-sync';

/** The account's trips that this browser does not have. */
@Component({
  selector: 'app-account-trips',
  imports: [Button, Dialog],
  host: { class: 'block' },
  template: `
    @if (account.elsewhere().length) {
      <h2 class="mt-4 font-semibold">In your account, not in this browser</h2>
      <ul aria-label="Account trips not in this browser">
        @for (trip of account.elsewhere(); track trip.id) {
          <li class="border-surface border-t py-3">
            <h3 class="font-semibold break-words">{{ trip.name }}</h3>
            <p class="text-muted-color mb-2 text-sm">
              {{ trip.stopCount }} {{ trip.stopCount === 1 ? 'stop' : 'stops' }}, changed
              {{ changedAt(trip) }}
            </p>
            <div class="flex flex-wrap gap-2">
              <app-button
                label="Add to this browser"
                [ariaLabel]="'Add to this browser: ' + trip.name"
                (pressed)="add(trip)"
              />
              <app-button
                label="Delete from account"
                variant="secondary"
                [ariaLabel]="'Delete from account: ' + trip.name"
                (pressed)="startDelete(trip)"
              />
            </div>
          </li>
        }
      </ul>
    }

    <app-dialog header="Delete from account?" [(visible)]="deleting">
      <p class="mb-3 break-words">
        “{{ target()?.name }}” will be deleted from your account. This cannot be undone. Devices
        that already have it keep their copies.
      </p>
      <div class="flex justify-end gap-2">
        <app-button label="Cancel" variant="secondary" (pressed)="deleting.set(false)" />
        <app-button label="Delete from account" (pressed)="delete()" />
      </div>
    </app-dialog>
  `,
})
export class AccountTrips {
  readonly done = output<string>();
  readonly failed = output<unknown>();

  protected readonly account = inject(AccountSync);
  protected readonly target = signal<AccountTrip | null>(null);
  protected readonly deleting = signal(false);

  protected add({ id, name }: AccountTrip): Promise<void> {
    return this.attempt(async () => {
      await this.account.addToDevice(id);
      return `Added ${name} to this browser.`;
    });
  }

  protected startDelete(trip: AccountTrip): void {
    this.target.set(trip);
    this.deleting.set(true);
  }

  protected delete(): Promise<void> {
    // As the list showed it when the dialog opened.
    const trip = this.target();
    this.deleting.set(false);
    if (!trip) return Promise.resolve();
    return this.attempt(async () => {
      await this.account.removeFromAccount(trip.id, trip.revision);
      return `Deleted ${trip.name} from your account.`;
    });
  }

  /** Not `DatePipe`: it would add about 12 kB to the initial bundle. */
  protected changedAt({ updatedAt }: AccountTrip): string {
    const time = new Date(updatedAt);
    return Number.isNaN(time.getTime()) ? 'at an unknown time' : dateTime.format(time);
  }

  private async attempt(action: () => Promise<string>): Promise<void> {
    try {
      this.done.emit(await action());
    } catch (error) {
      this.failed.emit(error);
    }
  }
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
