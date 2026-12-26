import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { TRIP_LIMITS, type Stop } from '@roadtrip/core';
import { InputNumber } from '../../ui/input-number';
import { Textarea } from '../../ui/textarea';
import { TripStore } from '../trips/trip-store';
import { DeferredSave } from './deferred-save';
import { backUp, type Edit } from './unload-backup';

/** One duration field as typed. `invalid` is text that is not a number, such as `2-`. */
interface Entry {
  readonly value: number | null;
  readonly invalid: boolean;
}

interface Duration {
  readonly hours: Entry;
  readonly minutes: Entry;
}

const DURATION_ERROR = 'Enter a duration from 0 up to 365 days.';

const entry = (value: number | null): Entry => ({ value, invalid: false });

/** A browser reports text it cannot read as an empty value, so validity has to be asked for. */
const readEntry = (field: HTMLInputElement): Entry => ({
  value: Number.isNaN(field.valueAsNumber) ? null : field.valueAsNumber,
  invalid: field.validity.badInput,
});

const isRejected = ({ value, invalid }: Entry) => invalid || (value ?? 0) < 0;

/** Whole minutes, or null if the entry cannot be a visit duration. */
function totalMinutes({ hours, minutes }: Duration): number | null {
  if (isRejected(hours) || isRejected(minutes)) return null;
  const total = Math.round((hours.value ?? 0) * 60 + (minutes.value ?? 0));
  return total <= TRIP_LIMITS.visitMinutes ? total : null;
}

/**
 * A stop's note and visit duration. Both save when typing pauses, and when the note or the duration
 * as a whole is left; until then the fields show what was typed, not the stored value.
 */
@Component({
  selector: 'app-stop-notes',
  imports: [InputNumber, Textarea],
  // `beforeunload` leaves a write more time than `pagehide`, which some browsers send instead.
  host: {
    class: 'flex flex-col gap-3',
    '(window:beforeunload)': 'unload()',
    '(window:pagehide)': 'unload()',
  },
  template: `
    <app-textarea
      label="Note"
      [value]="note()"
      [maxLength]="noteLimit"
      (valueChange)="editNote($event)"
      (touch)="leaveNote()"
    />
    <!-- Read from the fields themselves: typing "-" into an empty one changes no value. -->
    <fieldset
      #durationFields
      (input)="editDuration()"
      (focusout)="leaveDuration($event)"
      (mousedown)="keepFocus($event)"
    >
      <legend class="mb-1 text-sm font-medium">Visit duration</legend>
      <div class="grid grid-cols-2 gap-2">
        <app-input-number
          label="Hours"
          [min]="0"
          [value]="duration().hours.value"
          [error]="hoursError()"
        />
        <app-input-number
          label="Minutes"
          [min]="0"
          [value]="duration().minutes.value"
          [error]="minutesError()"
        />
      </div>
    </fieldset>
  `,
})
export class StopNotes {
  private readonly store = inject(TripStore);
  private readonly injector = inject(Injector);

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
      ? { hours: entry(Math.floor(total / 60)), minutes: entry(total % 60) }
      : { hours: entry(null), minutes: entry(null) };
  });
  protected readonly hoursError = computed(() => {
    const draft = this.durationDraft();
    if (!draft || totalMinutes(draft) !== null) return null;
    // A total that is too long is put on the hours.
    return isRejected(draft.hours) || !isRejected(draft.minutes) ? DURATION_ERROR : null;
  });
  protected readonly minutesError = computed(() => {
    const draft = this.durationDraft();
    return draft && isRejected(draft.minutes) ? DURATION_ERROR : null;
  });

  private readonly durationFields =
    viewChild.required<ElementRef<HTMLFieldSetElement>>('durationFields');
  private unloading = false;
  private readonly noteSave = new DeferredSave();
  private readonly durationSave = new DeferredSave();

  constructor() {
    // Closing the details or leaving the page must not lose the last words typed.
    inject(DestroyRef).onDestroy(() => this.flush());
  }

  protected editNote(note: string): void {
    this.noteDraft.set(note);
    this.noteSave.schedule(this.saveLater({ note }));
  }

  protected leaveNote(): void {
    this.noteSave.flush();
    this.noteDraft.set(null);
  }

  protected editDuration(): void {
    const [hours, minutes] = this.durationFields().nativeElement.querySelectorAll('input');
    const draft = { hours: readEntry(hours), minutes: readEntry(minutes) };
    this.durationDraft.set(draft);
    const visitMinutes = totalMinutes(draft);
    // A rejected entry leaves the stored duration as it was.
    if (visitMinutes === null) this.durationSave.cancel();
    else this.durationSave.schedule(this.saveLater({ visitMinutes }));
  }

  /**
   * Pressing on a label or a gap would blur the field before the click reaches the next one, which
   * looks like leaving the duration.
   */
  protected keepFocus(event: MouseEvent): void {
    if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
  }

  /** Moving between hours and minutes is not leaving: redrawing then would change what is typed. */
  protected leaveDuration({ relatedTarget }: FocusEvent): void {
    if (this.durationFields().nativeElement.contains(relatedTarget as Node | null)) return;
    this.durationSave.flush();
    const draft = this.durationDraft();
    // A rejected entry stays, beside its error.
    if (!draft || totalMinutes(draft) === null) return;
    // The fields only redraw from a change to what was last rendered, so render the draft first:
    // on a busy machine typing and leaving can both happen before the next render.
    afterNextRender(
      () => {
        // Unless typed in again meanwhile.
        if (this.durationDraft() === draft) this.durationDraft.set(null);
      },
      { injector: this.injector },
    );
  }

  protected unload(): void {
    this.unloading = true;
    this.flush();
    this.unloading = false;
  }

  private flush(): void {
    this.noteSave.flush();
    this.durationSave.flush();
  }

  /** A save for the trip open now: another trip may hold a stop with the same id. */
  private saveLater(edit: Edit): () => void {
    const tripId = this.store.trip()?.id;
    const stopId = this.stop().id;
    return () => {
      const trip = this.store.trip();
      // Saving to an account can move the open trip to a new id, with what is being typed.
      const stop = this.store.isOpen(tripId) && trip?.stops.find(({ id }) => id === stopId);
      if (!trip || !stop) return;
      if (this.unloading) backUp(trip, stop, edit);
      this.store.updateStop(stopId, edit);
    };
  }
}
