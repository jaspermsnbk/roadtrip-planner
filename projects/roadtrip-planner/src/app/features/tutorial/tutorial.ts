import { Component, computed, linkedSignal, model } from '@angular/core';
import { Dialog } from '../../ui/dialog';

/** Names in quotes are the labels on screen: keep them in step with the UI. */
export const TUTORIAL_STEPS = [
  {
    title: 'Add stops',
    text: 'On the Planner page, type a place in “Add a stop by name” and pick a result, click or tap the map, or press “Add stop at map center”. Your trip is saved in this browser as you go.',
  },
  {
    title: 'Put them in order',
    text: 'Use the ↑ and ↓ buttons beside a stop, or drag it by the ⠿ handle. ✕ removes it. Turn on “Round trip (return to the start)” to drive back.',
  },
  {
    title: 'Plan each day',
    text: 'Under “Days”, set “Max drive hours per day” and “Daily start time”. The app suggests where each night falls. To choose for yourself, turn on “Stay overnight at …” on a stop along the way.',
  },
  {
    title: 'Notes and links',
    text: 'Open “Details” under a stop to write a note, set how long the visit lasts and add reference links.',
  },
  {
    title: 'Costs',
    text: '“Costs” adds up estimated fuel and tolls with what you enter. Set your car’s fuel economy, and add lodging and other amounts under “Lodging and stop costs”.',
  },
  {
    title: 'Places along the way',
    text: 'With two or more stops, go to “Along the way”, tick what you are looking for and press “Search along route”. “Add” makes a result one of your stops.',
  },
  {
    title: 'Share and export',
    text: 'Under “Navigate and export”, open directions in Google or Apple Maps, download GPX or KML, or print. Under “Share”, “Create share link” makes a read-only link: anyone who has it can read the whole trip, notes and costs included. “Help”, at the top, shows this again.',
  },
] as const;

/** A short walkthrough of the planner, in a dialog. */
@Component({
  selector: 'app-tutorial',
  imports: [Dialog],
  template: `
    <app-dialog header="How to plan a trip" [(visible)]="visible">
      <!-- Read out on each step; the first one through the button that has the focus. -->
      <div id="tutorial-step" aria-live="polite" aria-atomic="true">
        <p class="text-muted-color text-xs">Step {{ index() + 1 }} of {{ count }}</p>
        <h3 class="font-semibold">{{ step().title }}</h3>
        <p class="mt-1 text-sm">{{ step().text }}</p>
      </div>
      <div class="mt-4 flex gap-2 text-sm">
        <button
          type="button"
          class="close border-surface-500 mr-auto min-h-8 rounded border px-3"
          (click)="visible.set(false)"
        >
          {{ last() ? 'Close' : 'Skip' }}
        </button>
        <!-- aria-disabled rather than removed: the button keeps focus on the first step. -->
        <button
          type="button"
          class="back border-surface-500 min-h-8 rounded border px-3 aria-disabled:opacity-40"
          [attr.aria-disabled]="index() === 0"
          (click)="back()"
        >
          Back
        </button>
        <button
          type="button"
          autofocus
          class="next border-primary bg-primary min-h-8 rounded border px-3 font-medium text-white"
          aria-describedby="tutorial-step"
          (click)="next()"
        >
          {{ last() ? 'Done' : 'Next' }}
        </button>
      </div>
    </app-dialog>
  `,
})
export class Tutorial {
  readonly visible = model(false);

  protected readonly count = TUTORIAL_STEPS.length;
  /** Back to the first step each time it is opened or closed. */
  protected readonly index = linkedSignal({ source: this.visible, computation: () => 0 });
  protected readonly step = computed(() => TUTORIAL_STEPS[this.index()]);
  protected readonly last = computed(() => this.index() === this.count - 1);

  protected back(): void {
    this.index.update((index) => Math.max(index - 1, 0));
  }

  protected next(): void {
    if (this.last()) this.visible.set(false);
    else this.index.update((index) => index + 1);
  }
}
