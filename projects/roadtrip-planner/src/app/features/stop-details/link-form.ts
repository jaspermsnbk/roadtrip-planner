import { Component, computed, input, linkedSignal, output, signal } from '@angular/core';
import { form, FormField, maxLength, validate } from '@angular/forms/signals';
import { TRIP_LIMITS, type ReferenceLink } from '@roadtrip/core';
import { Button } from '../../ui/button';
import { InputText } from '../../ui/input-text';
import { linkDomain } from './link-domain';

export interface LinkValue {
  readonly url: string;
  /** Undefined clears a title. */
  readonly title: string | undefined;
}

/** Adds a link, or edits `link`. Only emits addresses the trip accepts. */
@Component({
  selector: 'app-link-form',
  imports: [Button, FormField, InputText],
  host: { class: 'block', '(keydown.escape)': 'cancelled.emit()' },
  template: `
    <form class="flex flex-col gap-2 py-1" novalidate (submit)="submit($event)">
      <app-input-text label="Link address" [formField]="fields.url" [error]="error()" />
      <app-input-text label="Title (optional)" [formField]="fields.title" />
      <div class="flex flex-wrap gap-2">
        <app-button type="submit" [label]="submitLabel()" />
        <app-button label="Cancel" variant="secondary" (pressed)="cancelled.emit()" />
      </div>
    </form>
  `,
})
export class LinkForm {
  readonly link = input<ReferenceLink>();
  readonly submitLabel = input.required<string>();
  readonly saved = output<LinkValue>();
  readonly cancelled = output<void>();

  /** Starts over only for another link, so that a change made elsewhere does not erase typing. */
  private readonly model = linkedSignal<string | undefined, { url: string; title: string }>({
    source: () => this.link()?.id,
    computation: () => ({ url: this.link()?.url ?? '', title: this.link()?.title ?? '' }),
  });
  protected readonly fields = form(this.model, (path) => {
    // Also limits what the field accepts.
    maxLength(path.title, TRIP_LIMITS.title);
    validate(path.url, ({ value }) => {
      const url = value().trim();
      if (linkDomain(url) !== null) return null;
      const message =
        url.length > TRIP_LIMITS.url
          ? `Use a link of at most ${TRIP_LIMITS.url} characters.`
          : 'Enter a link that starts with http:// or https://';
      return { kind: 'webUrl', message };
    });
  });
  private readonly submitted = signal(false);
  protected readonly error = computed(() =>
    this.submitted() ? (this.fields.url().errors()[0]?.message ?? null) : null,
  );

  protected submit(event: Event): void {
    event.preventDefault();
    this.submitted.set(true);
    if (this.fields().invalid()) return;
    const { url, title } = this.model();
    this.saved.emit({ url: url.trim(), title: title.trim() || undefined });
  }
}
