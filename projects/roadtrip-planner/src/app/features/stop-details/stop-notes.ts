import { Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { TRIP_LIMITS, type Stop } from '@roadtrip/core';
import { InputNumber } from '../../ui/input-number';
import { Textarea } from '../../ui/textarea';
import { TripStore, type StopPatch } from '../trips/trip-store';
import { DeferredSave } from './deferred-save';

interface Duration {
  readonly hours: number | null;
  readonly minutes: number | null;
}

/** Whole minutes, or null if the entry cannot be a visit duration. */
function totalMinutes({ hours, minutes }: Duration): number | null {
  if ((hours ?? 0) < 0 || (minutes ?? 0) < 0) return null;
  const total = Math.round((hours ?? 0) * 60 + (minutes ?? 0));
  return total <= TRIP_LIMITS.visitMinutes ? total : null;
}

/**
 * A stop's note and visit duration. Both save when typing pauses and when the field is left; until
 * then the field shows what was typed, not the stored value.
 */
@Component({
  selector: 'app-stop-notes',
  imports: [InputNumber, Textarea],
  host: { class: 'flex flex-col gap-3', '(window:pagehide)': 'flush()' },
  template: `
    <app-textarea
      label="Note"
      [value]="note()"
      [maxLength]="noteLimit"
      (valueChange)="editNote($event)"
      (touch)="leaveNote()"
    />
    <fieldset>
      <legend class="mb-1 text-sm font-medium">Visit duration</legend>
      <div class="grid grid-cols-2 gap-2">
        <app-input-number
          label="Hours"
          [min]="0"
          [value]="duration().hours"
          (valueChange)="editDuration({ hours: $event })"
          (touch)="leaveDuration()"
        />
        <app-input-number
          label="Minutes"
          [min]="0"
          [value]="duration().minutes"
          (valueChange)="editDuration({ minutes: $event })"
          (touch)="leaveDuration()"
        />
      </div>
      @if (durationError(); as error) {
        <p role="alert" class="mt-1 text-sm text-red-700">{{ error }}</p>
      }
    </fieldset>
  `,
})
export class StopNotes {
  private readonly store = inject(TripStore);

  readonly stop = input.required<Stop>();

  protected readonly noteLimit = TRIP_LIMITS.note;
  private readonly noteDraft = signal<string | null>(null);
  protected readonly note = computed(() => this.noteDraft() ?? this.stop().note);

  private readonly durationDraft = signal<Duration | null>(null);
  protected readonly duration = computed<Duration>(() => {
    const draft = this.durationDraft();
    if (draft) return draft;
    const total = this.stop().visitMinutes;
    return total
      ? { hours: Math.floor(total / 60), minutes: total % 60 }
      : { hours: null, minutes: null };
  });
  protected readonly durationError = computed(() => {
    const draft = this.durationDraft();
    return draft && totalMinutes(draft) === null ? 'Enter a duration from 0 up to 365 days.' : null;
  });

  private readonly noteSave = new DeferredSave();
  private readonly durationSave = new DeferredSave();

  constructor() {
    // Closing the details or leaving the page must not lose the last words typed.
    inject(DestroyRef).onDestroy(() => this.flush());
  }

  protected editNote(note: string): void {
    this.noteDraft.set(note);
    this.noteSave.schedule(() => this.save({ note }));
  }

  protected leaveNote(): void {
    this.noteSave.flush();
    this.noteDraft.set(null);
  }

  protected editDuration(change: Partial<Duration>): void {
    const draft = { ...this.duration(), ...change };
    this.durationDraft.set(draft);
    const visitMinutes = totalMinutes(draft);
    if (visitMinutes === null) this.durationSave.cancel();
    else this.durationSave.schedule(() => this.save({ visitMinutes }));
  }

  protected leaveDuration(): void {
    this.durationSave.flush();
    // A rejected entry stays, beside its error.
    if (!this.durationError()) this.durationDraft.set(null);
  }

  protected flush(): void {
    this.noteSave.flush();
    this.durationSave.flush();
  }

  private save(patch: StopPatch): void {
    // No trip is open while another one loads.
    if (this.store.trip()) this.store.updateStop(this.stop().id, patch);
  }
}
