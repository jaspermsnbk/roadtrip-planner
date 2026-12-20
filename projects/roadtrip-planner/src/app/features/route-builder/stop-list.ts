import { CdkDrag, CdkDropList, type CdkDragDrop } from '@angular/cdk/drag-drop';
import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  output,
  signal,
} from '@angular/core';
import type { Stop } from '@roadtrip/core';
import { TripStore } from '../trips/trip-store';
import { RouteState } from './route-state';
import { StopListItem } from './stop-list-item';

/** The trip's stops in driving order, reorderable by dragging or with each row's buttons. */
@Component({
  selector: 'app-stop-list',
  imports: [CdkDrag, CdkDropList, StopListItem],
  host: { class: 'block' },
  template: `
    @if (stops().length) {
      <ol aria-label="Stops" cdkDropList (cdkDropListDropped)="drop($event)">
        @for (stop of stops(); track stop.id) {
          <li cdkDrag cdkDragLockAxis="y" [attr.data-stop]="stop.id">
            <app-stop-list-item
              [stop]="stop"
              [index]="$index"
              [count]="stops().length"
              [roundTrip]="roundTrip()"
              [leg]="state.route()?.legs?.[$index]"
              (moved)="move(stop, $event)"
              (removed)="remove(stop, $index)"
            />
          </li>
        }
      </ol>
    } @else {
      <p class="text-muted-color text-sm">No stops yet. Search above or click the map.</p>
    }
    <p aria-live="polite" class="sr-only">{{ announcement() }}</p>
  `,
})
export class StopList {
  private readonly store = inject(TripStore);
  protected readonly state = inject(RouteState);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);

  /** The last stop was removed, so focus has nowhere to go in the list. */
  readonly emptied = output<void>();

  protected readonly stops = computed(() => this.store.trip()?.stops ?? []);
  protected readonly roundTrip = computed(() => this.store.trip()?.settings.roundTrip ?? false);
  protected readonly announcement = signal('');

  protected drop({ previousIndex, currentIndex }: CdkDragDrop<unknown>): void {
    if (previousIndex === currentIndex) return;
    this.reorder(this.stops()[previousIndex], currentIndex);
  }

  protected move(stop: Stop, to: number): void {
    const focused = document.activeElement;
    this.reorder(stop, to);
    // Reordering can detach the row, which drops focus.
    this.afterRender(() => (focused as HTMLElement | null)?.focus());
  }

  protected remove(stop: Stop, index: number): void {
    this.store.removeStop(stop.id);
    this.announcement.set(`Removed ${stop.name}.`);
    const next = this.stops()[Math.min(index, this.stops().length - 1)];
    if (!next) this.emptied.emit();
    else {
      this.afterRender(() =>
        this.element.querySelector<HTMLElement>(`[data-stop="${next.id}"] .select`)?.focus(),
      );
    }
  }

  private reorder(stop: Stop, to: number): void {
    this.store.moveStop(stop.id, to);
    this.announcement.set(`Moved ${stop.name} to position ${to + 1} of ${this.stops().length}.`);
  }

  private afterRender(run: () => void): void {
    afterNextRender(run, { injector: this.injector });
  }
}
