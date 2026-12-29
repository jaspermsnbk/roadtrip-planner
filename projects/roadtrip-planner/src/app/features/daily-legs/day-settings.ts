import { Component, computed, inject, linkedSignal } from '@angular/core';
import { DateInput } from '../../ui/date-input';
import { InputNumber } from '../../ui/input-number';
import { TimeInput } from '../../ui/time-input';
import { TripStore } from '../trips/trip-store';

/** How long to drive each day, and when to set off. Valid entries are saved at once. */
@Component({
  selector: 'app-day-settings',
  imports: [DateInput, InputNumber, TimeInput],
  host: { class: 'grid grid-cols-2 items-start gap-3' },
  template: `
    <app-input-number
      label="Max drive hours per day"
      [min]="1"
      [max]="24"
      [value]="hours()"
      (valueChange)="setHours($event)"
      [error]="hoursError()"
    />
    <app-time-input
      label="Daily start time"
      [value]="startTime()"
      (valueChange)="setStartTime($event)"
      [error]="startTime() ? null : 'Enter a time.'"
    />
    <app-date-input label="Departure date" [value]="date()" (valueChange)="setDate($event)" />
  `,
})
export class DaySettings {
  private readonly store = inject(TripStore);

  private readonly savedMinutes = computed(
    () => this.store.trip()?.settings.maxDriveMinutesPerDay ?? null,
  );
  private readonly savedTime = computed(() => this.store.trip()?.settings.dayStartTime ?? '');

  /** What is in each field: the saved value, until the entry differs. */
  protected readonly hours = linkedSignal<number | null, number | null>({
    source: this.savedMinutes,
    computation: (minutes, previous) => {
      if (minutes === null) return null;
      // An entry that saved as these minutes is left as typed, not rounded under the cursor.
      const typed = previous?.value ?? null;
      return typed !== null && Math.round(typed * 60) === minutes
        ? typed
        : Math.round((minutes / 60) * 100) / 100;
    },
  });
  protected readonly startTime = linkedSignal(() => this.savedTime());

  protected readonly date = linkedSignal(() => this.store.trip()?.settings.departureDate ?? '');

  protected readonly hoursError = computed(() =>
    isDayLength(this.hours()) ? null : 'Enter 1 to 24 hours.',
  );

  protected setHours(hours: number | null): void {
    this.hours.set(hours);
    if (isDayLength(hours)) {
      this.store.updateSettings({ maxDriveMinutesPerDay: Math.round(hours * 60) });
    }
  }

  protected setStartTime(time: string): void {
    this.startTime.set(time);
    if (time) this.store.updateSettings({ dayStartTime: time });
  }

  /** Optional: clearing it leaves the trip undated. */
  protected setDate(date: string): void {
    this.date.set(date);
    // A date field lets a year run past four digits.
    if (!date || /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      this.store.updateSettings({ departureDate: date || null });
    }
  }
}

const isDayLength = (hours: number | null): hours is number =>
  hours !== null && hours >= 1 && hours <= 24;
