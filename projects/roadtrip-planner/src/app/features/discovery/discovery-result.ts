import { afterRenderEffect, Component, computed, ElementRef, inject, input } from '@angular/core';
import { formatDistance, formatDuration } from '../route-builder/format';
import { CATEGORY_LABELS, chargerSummary } from './discovery';
import { DiscoveryState, type Result } from './discovery-state';

/** One place found along the route. */
@Component({
  selector: 'li[app-discovery-result]',
  host: {
    class: 'border-surface flex items-start gap-2 border-b py-2',
    '[class.border-l-4]': 'selected()',
    '[class.border-l-primary]': 'selected()',
    '[class.pl-2]': 'selected()',
  },
  template: `
    <div class="min-w-0 flex-1">
      <button
        type="button"
        class="min-h-6 text-left text-sm font-medium break-words"
        [attr.aria-pressed]="selected()"
        (click)="state.selectedId.set(result().poi.id)"
      >
        {{ result().poi.name }}
      </button>
      <p class="text-muted-color text-xs">{{ category() }} · {{ detour() }}</p>
      <p class="text-muted-color text-xs break-words">{{ distances() }}</p>
      @if (charger(); as charger) {
        <p class="text-muted-color text-xs break-words">{{ charger }}</p>
      }
      @if (result().poi.website; as url) {
        <a
          class="text-primary inline-block min-h-6 text-xs break-all underline"
          [href]="url"
          target="_blank"
          rel="noopener noreferrer"
          [attr.aria-label]="
            domain() + ', website of ' + result().poi.name + ', opens in a new tab'
          "
          >{{ domain() }}</a
        >
      }
    </div>
    <!-- aria-disabled rather than disabled: the button keeps focus once pressed. -->
    <button
      type="button"
      class="add border-surface min-h-8 shrink-0 rounded border px-3 text-sm aria-disabled:opacity-60"
      [attr.aria-label]="
        result().added ? result().poi.name + ' added' : 'Add ' + result().poi.name + ' as a stop'
      "
      [attr.aria-disabled]="result().added || !state.canAdd()"
      (click)="state.add(result())"
    >
      {{ result().added ? 'Added' : 'Add' }}
    </button>
  `,
})
export class DiscoveryResult {
  protected readonly state = inject(DiscoveryState);

  readonly result = input.required<Result>();

  protected readonly selected = computed(() => this.state.selectedId() === this.result().poi.id);
  protected readonly category = computed(() => CATEGORY_LABELS[this.result().poi.category]);
  protected readonly detour = computed(() => {
    const { detourSeconds, added } = this.result();
    if (added) return 'on your route';
    return detourSeconds === undefined
      ? 'detour time unknown'
      : `adds ${formatDuration(detourSeconds)}`;
  });
  protected readonly distances = computed(() => {
    const { offsetMeters, fromPreviousMeters, previousStop } = this.result();
    return `${formatDistance(offsetMeters)} off route, ${formatDistance(fromPreviousMeters)} after ${previousStop}`;
  });
  protected readonly charger = computed(() => {
    const { poi } = this.result();
    return poi.category === 'charging' ? chargerSummary(poi) : '';
  });
  protected readonly domain = computed(() => {
    const url = this.result().poi.website;
    return url ? new URL(url).hostname : '';
  });

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // A place picked on the map may be far down the list.
    afterRenderEffect(() => {
      if (this.selected()) element.scrollIntoView?.({ block: 'nearest' });
    });
  }
}
