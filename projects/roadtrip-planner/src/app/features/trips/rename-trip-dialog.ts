import { Component, inject, model, output, signal } from '@angular/core';
import { TRIP_LIMITS } from '@roadtrip/core';
import { Button } from '../../ui/button';
import { Dialog } from '../../ui/dialog';
import { InputText } from '../../ui/input-text';
import { TripStore } from './trip-store';

/** The "Rename trip" dialog, shared by the trips page and the planner. */
@Component({
  selector: 'app-rename-trip-dialog',
  imports: [Button, Dialog, InputText],
  template: `
    <app-dialog header="Rename trip" [(visible)]="visible">
      <form class="flex flex-col gap-3" (submit)="submit($event)">
        <app-input-text
          label="Trip name"
          [(value)]="draft"
          [maxLength]="maxName"
          [error]="draft().trim() ? null : 'Enter a name.'"
        />
        <div class="flex justify-end gap-2">
          <app-button label="Cancel" variant="secondary" (pressed)="visible.set(false)" />
          <app-button label="Save" type="submit" [disabled]="!draft().trim()" />
        </div>
      </form>
    </app-dialog>
  `,
})
export class RenameTripDialog {
  private readonly store = inject(TripStore);

  readonly visible = model(false);
  /** The saved, trimmed name. */
  readonly renamed = output<string>();
  /** The rename could not be saved. */
  readonly failed = output<unknown>();

  protected readonly maxName = TRIP_LIMITS.name;
  protected readonly draft = signal('');
  private readonly tripId = signal<string | null>(null);
  private wasOpen = false;

  /** Opens the dialog for a trip, with its current name filled in. */
  open(tripId: string, name: string): void {
    this.tripId.set(tripId);
    this.wasOpen = this.store.trip()?.id === tripId;
    this.draft.set(name);
    this.visible.set(true);
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const chosen = this.tripId();
    // Saving to an account can move the open trip to a new id while the dialog is up. Not so a
    // dialog for another trip, even the one the open trip moved from.
    const id = chosen && this.wasOpen && this.store.isOpen(chosen) ? this.store.trip()!.id : chosen;
    const name = this.draft().trim();
    if (!id || !name) return;
    this.visible.set(false);
    try {
      await this.store.renameTrip(id, name);
      this.renamed.emit(name);
    } catch (error) {
      this.failed.emit(error);
    }
  }
}
