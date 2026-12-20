import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
} from '@angular/core';
import type { ReferenceLink, Stop } from '@roadtrip/core';
import { TripStore } from '../trips/trip-store';
import { linkDomain } from './link-domain';
import { LinkForm, type LinkValue } from './link-form';

/** A stop's reference links: add, edit and remove. One form is open at a time. */
@Component({
  selector: 'app-stop-links',
  imports: [LinkForm],
  host: { class: 'block' },
  template: `
    <h3 class="mb-1 text-sm font-medium">Reference links</h3>
    @if (rows().length) {
      <ul [attr.aria-label]="'Reference links for ' + stop().name">
        @for (row of rows(); track row.link.id) {
          <li class="border-surface border-b py-1">
            @if (editing() === row.link.id) {
              <app-link-form
                submitLabel="Save link"
                [link]="row.link"
                (saved)="update(row.link, $event)"
                (cancelled)="close(row.link.id)"
              />
            } @else {
              <div class="flex items-start gap-1">
                <div class="min-w-0 flex-1 text-sm">
                  @if (row.domain) {
                    <a
                      class="text-primary line-clamp-2 break-all underline"
                      target="_blank"
                      rel="noopener noreferrer"
                      [href]="row.link.url"
                      >{{ row.link.title || row.link.url
                      }}<span class="sr-only"> (opens in a new tab)</span></a
                    >
                    <span class="domain text-muted-color block text-xs break-all">{{
                      row.domain
                    }}</span>
                  } @else {
                    <span class="break-all">{{ row.link.url }}</span>
                  }
                </div>
                <button
                  type="button"
                  class="border-surface min-h-8 shrink-0 rounded border px-2 text-xs"
                  [attr.data-edit]="row.link.id"
                  [attr.aria-label]="'Edit link ' + row.name"
                  (click)="open(row.link.id)"
                >
                  Edit
                </button>
                <button
                  type="button"
                  class="border-surface min-h-8 shrink-0 rounded border px-2 text-xs"
                  [attr.aria-label]="'Remove link ' + row.name"
                  (click)="remove(row.link, $index)"
                >
                  Remove
                </button>
              </div>
            }
          </li>
        }
      </ul>
    }
    @if (editing() === 'new') {
      <app-link-form submitLabel="Add link" (saved)="add($event)" (cancelled)="close('new')" />
    } @else {
      <button
        type="button"
        class="add text-primary min-h-8 text-sm font-medium underline"
        (click)="open('new')"
      >
        Add a link
      </button>
    }
    <p aria-live="polite" class="sr-only">{{ announcement() }}</p>
  `,
})
export class StopLinks {
  private readonly store = inject(TripStore);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);

  readonly stop = input.required<Stop>();

  /** The id of the link being edited, `new` while adding one, or null. */
  protected readonly editing = signal<string | null>(null);
  protected readonly announcement = signal('');
  protected readonly rows = computed(() =>
    this.stop().links.map((link) => {
      const domain = linkDomain(link.url);
      return { link, domain, name: link.title || domain || link.url };
    }),
  );

  protected open(id: string): void {
    this.editing.set(id);
    this.focus('app-link-form input');
  }

  /** Closes the form and returns focus to the button that opened it. */
  protected close(id: string): void {
    this.editing.set(null);
    this.focus(id === 'new' ? '.add' : `[data-edit="${id}"]`);
  }

  protected add(value: LinkValue): void {
    this.store.addLink(this.stop().id, value);
    this.announcement.set('Link added.');
    this.close('new');
  }

  protected update(link: ReferenceLink, value: LinkValue): void {
    this.store.updateLink(this.stop().id, link.id, value);
    this.announcement.set('Link saved.');
    this.close(link.id);
  }

  protected remove(link: ReferenceLink, index: number): void {
    const { links } = this.stop();
    const next = links[index + 1] ?? links[index - 1];
    this.store.removeLink(this.stop().id, link.id);
    this.announcement.set('Link removed.');
    this.focus(next ? `[data-edit="${next.id}"]` : '.add');
  }

  private focus(selector: string): void {
    afterNextRender(() => this.element.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
}
