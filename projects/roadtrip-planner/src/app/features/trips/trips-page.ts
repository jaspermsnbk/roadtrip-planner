import {
  Component,
  DOCUMENT,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  MAX_BACKUP_FILE_BYTES,
  MAX_IMPORT_FILE_BYTES,
  TripDataError,
  decodeRouteFile,
  parseRouteFile,
} from '@roadtrip/core';
import { Button } from '../../ui/button';
import { Dialog } from '../../ui/dialog';
import { AccountNotices } from '../account/account-notices';
import { AccountSync } from '../account/account-sync';
import { AccountTripControls } from '../account/account-trip-controls';
import { AccountTrips } from '../account/account-trips';
import { CoEditing, type StillShared } from '../coediting/co-editing';
import { ShareServerError } from '../share/share-server';
import { UNSAVED_MESSAGE, describeProblem } from './messages';
import { RenameTripDialog } from './rename-trip-dialog';
import { TripStore, type TripSummary } from './trip-store';

/** Route owned by T02; T17 added GPX and KML import, T35 the account. */
@Component({
  selector: 'app-trips-page',
  imports: [AccountNotices, AccountTripControls, AccountTrips, Button, Dialog, RenameTripDialog],
  host: { class: 'mx-auto block max-w-2xl p-4' },
  template: `
    <h1 #heading tabindex="-1" class="mb-2 text-xl font-semibold">Trips</h1>
    <p class="text-muted-color mb-4 text-sm">
      Trips are saved in this browser automatically. Export a trip to keep a backup.
      @if (account.trips()) {
        Trips you make while signed in are also saved to your account, and your account's trips
        appear here.
      }
    </p>

    @if (store.error(); as error) {
      <p role="alert">{{ error }}</p>
    } @else {
      <div class="mb-4 flex flex-wrap items-end gap-4">
        <app-button label="New trip" (pressed)="create()" />
        <label class="flex min-w-0 flex-col gap-1 text-sm font-medium">
          Import a trip file
          <input
            #file
            type="file"
            accept=".json,.gpx,.kml,application/json,application/gpx+xml,application/vnd.google-earth.kml+xml"
            aria-describedby="import-help"
            class="max-w-full font-normal"
            (change)="import(file)"
          />
        </label>
      </div>
      <p id="import-help" class="text-muted-color mb-4 text-sm">
        Import a backup, or a GPX or KML file from another map tool. Google Maps saved lists cannot
        be read directly; a map made in Google My Maps can be exported as KML.
      </p>

      @if (store.unsaved()) {
        <p role="alert" class="mb-2 text-sm font-medium text-red-700">{{ unsavedMessage }}</p>
      }
      <p role="status" class="text-sm">{{ message() }}</p>
      @if (problem()) {
        <p role="alert" class="mb-2 text-sm text-red-700">{{ problem() }}</p>
      }
      <app-account-notices [offerLocal]="true" />

      <ul aria-label="Saved trips">
        @for (trip of store.trips(); track trip.id) {
          <li class="border-surface border-t py-3">
            <h2 class="font-semibold break-words">{{ trip.label }}</h2>
            <p class="text-muted-color mb-2 text-sm">
              {{ trip.stopCount }} {{ trip.stopCount === 1 ? 'stop' : 'stops' }}, changed
              {{ changedAt(trip) }}
              @if (trip.id === store.trip()?.id) {
                (current)
              }
            </p>
            <div class="flex flex-wrap gap-2">
              <app-button label="Open" [ariaLabel]="'Open ' + trip.label" (pressed)="open(trip)" />
              <app-button
                label="Rename"
                variant="secondary"
                [ariaLabel]="'Rename ' + trip.label"
                (pressed)="startRename(trip)"
              />
              <app-button
                label="Export"
                variant="secondary"
                [ariaLabel]="'Export ' + trip.label"
                (pressed)="export(trip)"
              />
              <app-button
                label="Delete"
                variant="secondary"
                [ariaLabel]="'Delete ' + trip.label"
                (pressed)="startDelete(trip)"
              />
            </div>
            <app-account-trip-controls
              [trip]="trip"
              (done)="accountDone($event)"
              (failed)="accountFailed($event)"
            />
          </li>
        }
      </ul>

      <app-account-trips (done)="accountDone($event)" (failed)="accountFailed($event)" />

      @if (coEditing.stillShared().length) {
        <h2 class="mt-4 font-semibold">Deleted, but still shared</h2>
        <p class="text-muted-color mb-2 text-sm">
          Others can still edit these. End the sharing when the share server answers.
        </p>
        <ul aria-label="Deleted trips still shared">
          @for (shared of coEditing.stillShared(); track shared.tripId) {
            <li class="border-surface flex flex-wrap items-center gap-2 border-t py-3">
              <span class="min-w-0 flex-1 break-words">{{ shared.name }}</span>
              <app-button
                label="Stop sharing"
                variant="secondary"
                [ariaLabel]="'Stop sharing ' + shared.name"
                (pressed)="stopSharing(shared)"
              />
            </li>
          }
        </ul>
      }
    }

    <app-rename-trip-dialog
      #renameDialog
      [(visible)]="renaming"
      (renamed)="renamed($event)"
      (failed)="renameFailed($event)"
    />

    <app-dialog header="Delete trip?" [(visible)]="deleting">
      @if (removable()) {
        <p class="mb-3 break-words">
          “{{ target()?.label }}” is saved to your account. Delete it everywhere, or remove it from
          this device only?
        </p>
        <p class="mb-3">
          Everywhere also deletes the copy in your account, so your other devices lose it. This
          cannot be undone. From this device only, the account keeps it and this device will not
          bring it back until you add it again from the list below.
        </p>
        @if (unsent()) {
          <p class="mb-3 font-medium">
            The account does not have your latest changes. Removing it from this device loses them.
          </p>
        }
      } @else {
        <p class="mb-3 break-words">
          “{{ target()?.label }}” will be deleted{{ linked() ? ' from this browser' : '' }}. This
          cannot be undone.
        </p>
        @if (linked()) {
          <p class="mb-3">The copy in the account stays.</p>
        }
      }
      @if (role() === 'owner') {
        <p class="mb-3">
          You are sharing this trip. Deleting it also ends the sharing for everyone; their copies
          stay.
        </p>
      } @else if (role() === 'guest') {
        <p class="mb-3">You will stop editing it with the others. Their trip does not change.</p>
      }
      <div class="flex flex-wrap justify-end gap-2">
        <app-button label="Cancel" variant="secondary" (pressed)="deleting.set(false)" />
        @if (removable()) {
          <app-button
            label="Remove from this device"
            variant="secondary"
            (pressed)="delete(false)"
          />
          <app-button label="Delete everywhere" (pressed)="delete(true)" />
        } @else {
          <app-button label="Delete trip" (pressed)="delete(false)" />
        }
      </div>
    </app-dialog>
  `,
})
export default class TripsPage {
  protected readonly store = inject(TripStore);
  protected readonly coEditing = inject(CoEditing);
  protected readonly account = inject(AccountSync);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly renameDialog = viewChild.required<RenameTripDialog>('renameDialog');

  protected readonly unsavedMessage = UNSAVED_MESSAGE;
  protected readonly message = signal('');
  protected readonly problem = signal('');
  protected readonly target = signal<TripSummary | null>(null);
  protected readonly renaming = signal(false);
  protected readonly deleting = signal(false);

  protected readonly unsent = signal(false);
  /** The account's copy as it was when the delete dialog opened. */
  private seenRevision: string | undefined;
  protected readonly linked = computed(() => {
    const target = this.target();
    return !!target && this.account.status(target.id).state !== 'none';
  });
  protected readonly removable = computed(() => {
    const target = this.target();
    return !!target && this.account.canRemove(target.id);
  });
  protected readonly role = computed(() => {
    const target = this.target();
    return target ? this.coEditing.roleIn(target.id) : null;
  });

  constructor() {
    // The list of what is in the account.
    void this.account.refresh();
  }

  protected accountDone(message: string): void {
    this.message.set(message);
    this.problem.set('');
    // The button that was pressed may be gone.
    this.heading().nativeElement.focus();
  }

  protected accountFailed(error: unknown): void {
    this.message.set('');
    this.problem.set(describeProblem(error));
  }

  protected create(): Promise<void> {
    return this.attempt(async () => {
      await this.store.createTrip();
      await this.router.navigateByUrl('/');
    });
  }

  protected open(trip: TripSummary): Promise<void> {
    return this.attempt(async () => {
      if (!(await this.store.openTrip(trip.id))) throw new Error('That trip could not be read');
      await this.router.navigateByUrl('/');
    });
  }

  protected startRename(trip: TripSummary): void {
    this.target.set(trip);
    this.renameDialog().open(trip.id, trip.name);
  }

  protected renamed(name: string): void {
    this.message.set(`Renamed to ${name}.`);
    this.problem.set('');
  }

  protected renameFailed(error: unknown): void {
    this.message.set('');
    this.problem.set(describeProblem(error));
  }

  protected startDelete(trip: TripSummary): void {
    this.target.set(trip);
    this.unsent.set(false);
    this.seenRevision = this.account.revisionOf(trip.id);
    this.deleting.set(true);
    void this.account.hasUnsent(trip.id).then(
      (unsent) => this.target() === trip && this.unsent.set(unsent),
      () => undefined,
    );
  }

  protected delete(everywhere: boolean): Promise<void> {
    const trip = this.target();
    // Asked for, even if it can no longer be done: then nothing is deleted.
    const remove = everywhere;
    const seen = this.seenRevision;
    this.deleting.set(false);
    if (!trip) return Promise.resolve();
    return this.attempt(async () => {
      // First, so that a refusal leaves the trip here too.
      if (remove) await this.account.removeFromAccount(trip.id, seen);
      const ended = await this.account.delete(trip.id, () =>
        this.coEditing.deleteTrip(trip.id, trip.name),
      );
      this.message.set(`Deleted ${trip.name}.`);
      // It may now be one of the account's trips that this browser does not have.
      void this.account.refresh();
      if (!ended) {
        this.problem.set(
          'The share server could not be reached, so others can still edit that trip. ' +
            'End the sharing below.',
        );
      }
      // The button that opened the dialog went away with its trip.
      this.heading().nativeElement.focus();
    });
  }

  protected stopSharing({ tripId, name }: StillShared): Promise<void> {
    return this.attempt(async () => {
      try {
        await this.coEditing.stop(tripId);
      } catch (error) {
        if (!(error instanceof ShareServerError)) throw error;
        this.problem.set(error.message);
        return;
      }
      this.message.set(`Sharing of ${name} ended.`);
      this.heading().nativeElement.focus();
    });
  }

  protected export(trip: TripSummary): Promise<void> {
    return this.attempt(async () => {
      const content = await this.store.exportTrip(trip.id);
      const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
      const link = this.document.createElement('a');
      link.href = url;
      link.download = fileName(trip.name);
      link.click();
      setTimeout(() => URL.revokeObjectURL(url));
      this.message.set(`Exported ${trip.name}.`);
    });
  }

  protected import(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    // Lets the same file be chosen again.
    input.value = '';
    if (!file) return Promise.resolve();
    return this.attempt(async () => {
      if (/\.kmz$/i.test(file.name)) {
        throw new TripDataError('KMZ files cannot be read. Export the map as KML instead.');
      }
      // Told apart by content too: phones do not always keep a file's extension.
      const start = (await file.slice(0, 100).text()).replace(/[\0\uFFFD]/g, '').trimStart();
      let count = 1;
      let warnings: readonly string[] = [];
      if (/\.(gpx|kml)$/i.test(file.name) || start.startsWith('<')) {
        warnings = await this.importRoute(file);
      } else {
        count = await this.importBackup(file);
      }
      const what = count === 1 ? this.store.trip()?.name : `${count} trips`;
      this.message.set([`Imported ${what}.`, ...warnings].join(' '));
    });
  }

  private async importBackup(file: File): Promise<number> {
    if (file.size > MAX_BACKUP_FILE_BYTES) {
      throw new TripDataError('This file is too large to be a trip file (the limit is 50 MB).');
    }
    return (await this.store.importBackup(await file.text())).length;
  }

  private async importRoute(file: File): Promise<readonly string[]> {
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      throw new TripDataError('This file is too large to import (the limit is 20 MB).');
    }
    const content = decodeRouteFile(new Uint8Array(await file.arrayBuffer()));
    const { trip, warnings } = parseRouteFile(content, {
      now: new Date().toISOString(),
      fallbackName: file.name.replace(/\.[^.]*$/, ''),
    });
    await this.store.addTrip(trip);
    return warnings;
  }

  /** Not `DatePipe`: it would add about 12 kB to the initial bundle. */
  protected changedAt(trip: TripSummary): string {
    return dateTime.format(new Date(trip.updatedAt));
  }

  private async attempt(action: () => Promise<void>): Promise<void> {
    this.message.set('');
    this.problem.set('');
    try {
      await action();
    } catch (error) {
      this.problem.set(describeProblem(error));
    }
  }
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function fileName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  return `${slug || 'trip'}.roadtrip.json`;
}
