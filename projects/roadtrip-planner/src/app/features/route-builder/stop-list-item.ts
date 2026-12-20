import { CdkDragHandle } from '@angular/cdk/drag-drop';
import {
  afterRenderEffect,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  output,
} from '@angular/core';
import type { RouteLeg, Stop } from '@roadtrip/core';
import { StopSchedule } from '../daily-legs/stop-schedule';
import { StopDetails } from '../stop-details/stop-details';
import { formatDistance, formatDuration } from './format';
import { RouteState } from './route-state';

/**
 * One row of the stop list. Later tickets add to a row through `StopSchedule` (T05) and
 * `StopDetails` (T06), not by editing this.
 */
@Component({
  selector: 'app-stop-list-item',
  imports: [CdkDragHandle, StopDetails, StopSchedule],
  host: {
    class: 'border-surface bg-surface-0 block border-b py-2',
    '[class.border-l-4]': 'selected()',
    '[class.border-l-primary]': 'selected()',
  },
  template: `
    <div class="flex items-center gap-1">
      <!-- Pointer and touch only; the arrow buttons are the keyboard alternative. -->
      <span
        cdkDragHandle
        aria-hidden="true"
        class="drag-handle text-muted-color flex size-8 shrink-0 cursor-grab items-center justify-center"
        >⠿</span
      >
      <button
        type="button"
        class="select min-h-8 min-w-0 flex-1 text-left text-sm font-medium break-words"
        [attr.aria-pressed]="selected()"
        (click)="state.selectStop(stop().id)"
      >
        {{ index() + 1 }}. {{ stop().name }}
      </button>
      <button
        type="button"
        class="move-up border-surface size-8 shrink-0 rounded border aria-disabled:opacity-40"
        [attr.aria-label]="'Move ' + stop().name + ' up'"
        [attr.aria-disabled]="index() === 0"
        (click)="move(-1)"
      >
        ↑
      </button>
      <button
        type="button"
        class="move-down border-surface size-8 shrink-0 rounded border aria-disabled:opacity-40"
        [attr.aria-label]="'Move ' + stop().name + ' down'"
        [attr.aria-disabled]="index() === count() - 1"
        (click)="move(1)"
      >
        ↓
      </button>
      <button
        type="button"
        class="remove border-surface size-8 shrink-0 rounded border"
        [attr.aria-label]="'Remove ' + stop().name"
        (click)="removed.emit()"
      >
        ✕
      </button>
    </div>
    <div class="pl-9">
      @if (role(); as role) {
        <p class="text-muted-color text-xs">{{ role }}</p>
      }
      @if (legText(); as text) {
        <p class="text-muted-color text-xs">{{ text }}</p>
      }
      <app-stop-schedule [stopId]="stop().id" />
      <app-stop-details [stopId]="stop().id" />
    </div>
  `,
})
export class StopListItem {
  protected readonly state = inject(RouteState);

  readonly stop = input.required<Stop>();
  readonly index = input.required<number>();
  readonly count = input.required<number>();
  readonly roundTrip = input.required<boolean>();
  /** The drive from this stop to the next, when known. */
  readonly leg = input<RouteLeg>();
  /** The wanted new position. */
  readonly moved = output<number>();
  readonly removed = output<void>();

  protected readonly selected = computed(() => this.state.selectedStopId() === this.stop().id);

  protected readonly role = computed(() => {
    if (this.index() === 0) return this.roundTrip() ? 'Start and end' : 'Start';
    return !this.roundTrip() && this.index() === this.count() - 1 ? 'End' : '';
  });

  protected readonly legText = computed(() => {
    const leg = this.leg();
    if (!leg) return '';
    const to = this.index() === this.count() - 1 ? 'Back to start' : 'To next stop';
    const { distanceMeters, durationSeconds } = leg;
    return `${to}: ${formatDistance(distanceMeters)}, ${formatDuration(durationSeconds)}`;
  });

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // A stop picked on the map may be far down the list.
    afterRenderEffect(() => {
      if (this.selected()) element.scrollIntoView?.({ block: 'nearest' });
    });
  }

  protected move(step: -1 | 1): void {
    const to = this.index() + step;
    if (to >= 0 && to < this.count()) this.moved.emit(to);
  }
}
