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
  MAX_IMPORT_FILE_BYTES,
  MAX_TRIP_FILE_BYTES,
  TRIP_LIMITS,
  TripDataError,
  decodeRouteFile,
  parseRouteFile,
} from '@roadtrip/core';
import { Button } from '../../ui/button';
import { Dialog } from '../../ui/dialog';
import { InputText } from '../../ui/input-text';
import { CoEditing, type StillShared } from '../coediting/co-editing';
import { ShareServerError } from '../share/share-server';
import { UNSAVED_MESSAGE, describeProblem } from './messages';
import { TripStore, type TripSummary } from './trip-store';

/** Route owned by T02; T17 added GPX and KML import. */
@Component({
  selector: 'app-trips-page',
  imports: [Button, Dialog, InputText],
  host: { class: 'mx-auto block max-w-2xl p-4' },
  template: `
    <h1 #heading tabindex="-1" class="mb-2 text-xl font-semibold">Trips</h1>
    <p class="text-muted-color mb-4 text-sm">
      Trips are saved in this browser automatically. Export a trip to keep a backup.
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
          </li>
        }
      </ul>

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

    <app-dialog header="Rename trip" [(visible)]="renaming">
      <form class="flex flex-col gap-3" (submit)="rename($event)">
        <app-input-text
          label="Trip name"
          [(value)]="name"
          [maxLength]="maxName"
          [error]="name().trim() ? null : 'Enter a name.'"
        />
        <div class="flex justify-end gap-2">
          <app-button label="Cancel" variant="secondary" (pressed)="renaming.set(false)" />
          <app-button label="Save" type="submit" [disabled]="!name().trim()" />
        </div>
      </form>
    </app-dialog>

    <app-dialog header="Delete trip?" [(visible)]="deleting">
      <p class="mb-3 break-words">
        “{{ target()?.label }}” will be deleted. This cannot be undone.
      </p>
      @if (role() === 'owner') {
        <p class="mb-3">
          You are sharing this trip. Deleting it also ends the sharing for everyone; their copies
          stay.
        </p>
      } @else if (role() === 'guest') {
        <p class="mb-3">You will stop editing it with the others. Their trip does not change.</p>
      }
      <div class="flex justify-end gap-2">
        <app-button label="Cancel" variant="secondary" (pressed)="deleting.set(false)" />
        <app-button label="Delete trip" (pressed)="delete()" />
      </div>
    </app-dialog>
  `,
})
export default class TripsPage {
  protected readonly store = inject(TripStore);
  protected readonly coEditing = inject(CoEditing);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  protected readonly unsavedMessage = UNSAVED_MESSAGE;
  protected readonly maxName = TRIP_LIMITS.name;
  protected readonly message = signal('');
  protected readonly problem = signal('');
  protected readonly target = signal<TripSummary | null>(null);
  protected readonly renaming = signal(false);
  protected readonly deleting = signal(false);
  protected readonly name = signal('');

  protected readonly role = computed(() => {
    const target = this.target();
    return target ? this.coEditing.roleIn(target.id) : null;
  });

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
    this.name.set(trip.name);
    this.renaming.set(true);
  }

  protected rename(event: Event): Promise<void> {
    event.preventDefault();
    const trip = this.target();
    const name = this.name().trim();
    if (!trip || !name) return Promise.resolve();
    this.renaming.set(false);
    return this.attempt(async () => {
      await this.store.renameTrip(trip.id, name);
      this.message.set(`Renamed to ${name}.`);
    });
  }

  protected startDelete(trip: TripSummary): void {
    this.target.set(trip);
    this.deleting.set(true);
  }

  protected delete(): Promise<void> {
    const trip = this.target();
    this.deleting.set(false);
    if (!trip) return Promise.resolve();
    return this.attempt(async () => {
      const ended = await this.coEditing.deleteTrip(trip.id, trip.name);
      this.message.set(`Deleted ${trip.name}.`);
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
      const warnings =
        /\.(gpx|kml)$/i.test(file.name) || start.startsWith('<')
          ? await this.importRoute(file)
          : await this.importBackup(file);
      this.message.set([`Imported ${this.store.trip()?.name}.`, ...warnings].join(' '));
    });
  }

  private async importBackup(file: File): Promise<readonly string[]> {
    if (file.size > MAX_TRIP_FILE_BYTES) {
      throw new TripDataError('This file is too large to be a trip file (the limit is 10 MB).');
    }
    await this.store.importTrip(await file.text());
    return [];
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
