import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AccountNotices } from '../account/account-notices';
import { AccountSync } from '../account/account-sync';
import { Button } from '../../ui/button';
import { Panel } from '../../ui/panel';
import { RenameTripDialog } from './rename-trip-dialog';
import { UNSAVED_MESSAGE, describeProblem } from './messages';
import { TripStore } from './trip-store';

/** Planner slot: picks the trip being edited. Renames the open trip; backups and deleting are on the trips page. */
@Component({
  selector: 'app-trip-switcher',
  imports: [AccountNotices, Button, Panel, RenameTripDialog, RouterLink],
  template: `
    <app-panel heading="Trip">
      @if (store.error(); as error) {
        <p role="alert">{{ error }}</p>
      } @else {
        @if (store.unsaved()) {
          <p role="alert" class="mb-2 text-sm text-red-700">{{ unsavedMessage }}</p>
        }
        @if (problem()) {
          <p role="alert" class="mb-2 text-sm text-red-700">{{ problem() }}</p>
        }
        <div class="flex items-end gap-2">
          <label class="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
            Current trip
            <select
              #picker
              class="border-surface bg-surface-0 w-full rounded-md border p-2 text-base font-normal"
              [disabled]="!store.trip()"
              (change)="open(picker)"
            >
              @for (summary of store.trips(); track summary.id) {
                <option [value]="summary.id" [selected]="summary.id === store.trip()?.id">
                  {{ summary.label }}
                </option>
              }
            </select>
          </label>
          <app-button
            label="Rename"
            variant="secondary"
            [ariaLabel]="'Rename ' + (store.trip()?.name ?? 'trip')"
            [disabled]="!store.trip()"
            (pressed)="startRename(renameDialog)"
          />
          <app-button label="New trip" variant="secondary" (pressed)="create()" />
        </div>
        <p role="status" class="mt-2 text-sm">{{ message() }}</p>
        @if (saving().state !== 'none') {
          <p class="text-muted-color text-sm">
            {{ saving().message }}
            @if (saving().state === 'conflict') {
              <a routerLink="/trips" class="underline">Sort it out under Trips</a>
            } @else if (saving().full) {
              <a routerLink="/account" class="underline">See what your account holds</a>
            }
          </p>
        }
        <app-account-notices />
        <app-rename-trip-dialog
          #renameDialog
          [(visible)]="renaming"
          (renamed)="message.set('Renamed to ' + $event + '.')"
          (failed)="renameFailed($event)"
        />
      }
    </app-panel>
  `,
})
export class TripSwitcher {
  protected readonly store = inject(TripStore);
  private readonly account = inject(AccountSync);
  protected readonly saving = computed(() => this.account.status(this.store.trip()?.id ?? ''));

  protected readonly unsavedMessage = UNSAVED_MESSAGE;
  protected readonly problem = signal('');
  protected readonly message = signal('');
  protected readonly renaming = signal(false);

  protected startRename(dialog: RenameTripDialog): void {
    const trip = this.store.trip();
    if (!trip) return;
    this.message.set('');
    this.problem.set('');
    dialog.open(trip.id, trip.name);
  }

  protected renameFailed(error: unknown): void {
    this.problem.set(describeProblem(error));
  }

  protected async create(): Promise<void> {
    this.problem.set('');
    this.message.set('');
    try {
      await this.store.createTrip();
    } catch (error) {
      this.problem.set(describeProblem(error));
    }
  }

  protected async open(picker: HTMLSelectElement): Promise<void> {
    this.problem.set('');
    this.message.set('');
    try {
      if (await this.store.openTrip(picker.value)) return;
      this.problem.set('That trip could not be read.');
    } catch (error) {
      this.problem.set(describeProblem(error));
    }
    // Show the trip that is still open.
    picker.value = this.store.trip()?.id ?? '';
  }
}
