import { Component, inject } from '@angular/core';
import { Button } from '../../ui/button';
import { Panel } from '../../ui/panel';
import { TripStore } from './trip-store';

/** Planner slot: picks the trip being edited. Renaming and backups are on the trips page. */
@Component({
  selector: 'app-trip-switcher',
  imports: [Button, Panel],
  template: `
    <app-panel heading="Trip">
      @if (store.error(); as error) {
        <p role="alert">{{ error }}</p>
      } @else {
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
                  {{ summary.name }}
                </option>
              }
            </select>
          </label>
          <app-button
            label="New trip"
            variant="secondary"
            [disabled]="!store.trip()"
            (pressed)="store.createTrip()"
          />
        </div>
      }
    </app-panel>
  `,
})
export class TripSwitcher {
  protected readonly store = inject(TripStore);

  protected async open(picker: HTMLSelectElement): Promise<void> {
    // A trip that cannot be read stays listed; show the one still open.
    if (!(await this.store.openTrip(picker.value))) picker.value = this.store.trip()?.id ?? '';
  }
}
