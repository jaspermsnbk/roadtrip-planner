import { Component, inject, signal } from '@angular/core';
import { TripDataError } from '@roadtrip/core';
import { Button } from '../../ui/button';
import { InputText } from '../../ui/input-text';
import { TripStore } from '../trips/trip-store';
import { ShareServer, ShareServerError, type PublishedLink } from './share-server';

const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

/** Short, revocable links through a share server, for those who have one. */
@Component({
  selector: 'app-share-server-panel',
  imports: [Button, InputText],
  host: { class: 'mt-4 block' },
  template: `
    <details [open]="!!server.address() || !!server.links().length">
      <summary class="cursor-pointer text-sm font-medium">Share server (optional)</summary>
      <p class="text-muted-color my-2 text-sm">
        A server you or someone you trust runs can store the trip behind a short link that you can
        revoke. Whoever runs it can read the trips stored there.
      </p>
      <form class="mb-2 flex flex-col items-start gap-2" (submit)="saveAddress($event)">
        <app-input-text
          class="w-full"
          label="Share server address"
          [(value)]="draft"
          [error]="addressError()"
        />
        <app-button label="Save address" type="submit" variant="secondary" />
      </form>
      @if (server.address()) {
        <app-button
          label="Create revocable link"
          [disabled]="busy() || !store.trip()?.stops?.length"
          (pressed)="publish()"
        />
      }
      <p role="status" class="mt-2 text-sm empty:mt-0">{{ message() }}</p>
      @if (server.links().length) {
        <h3 class="mt-2 text-sm font-medium">Links made in this browser</h3>
        <ul class="flex flex-col gap-3">
          @for (link of server.links(); track link.id) {
            <li class="text-sm">
              <p class="break-words">{{ link.name }}, {{ when(link) }}</p>
              <input
                #field
                type="text"
                readonly
                class="border-surface-500 my-1 w-full rounded border p-2"
                [attr.aria-label]="'Link to ' + link.name + ', ' + when(link)"
                [value]="server.linkTo(link)"
                (focus)="field.select()"
              />
              <app-button
                label="Revoke"
                variant="secondary"
                [ariaLabel]="'Revoke link to ' + link.name + ', ' + when(link)"
                [disabled]="busy()"
                (pressed)="revoke(link)"
              />
            </li>
          }
        </ul>
      }
    </details>
  `,
})
export class ShareServerPanel {
  protected readonly server = inject(ShareServer);
  protected readonly store = inject(TripStore);
  protected readonly draft = signal(this.server.address());
  protected readonly addressError = signal<string | null>(null);
  protected readonly message = signal('');
  protected readonly busy = signal(false);

  protected when({ createdAt }: PublishedLink): string {
    const time = new Date(createdAt);
    return Number.isNaN(time.getTime()) ? createdAt : date.format(time);
  }

  protected saveAddress(event: Event): void {
    event.preventDefault();
    const saved = this.server.setAddress(this.draft());
    this.addressError.set(saved ? null : 'Enter an address that starts with http:// or https://.');
    if (saved) {
      this.draft.set(this.server.address());
      this.message.set(this.server.address() ? 'Address saved.' : 'No share server is set.');
    }
  }

  protected async publish(): Promise<void> {
    const trip = this.store.trip();
    if (!trip) return;
    await this.run('Link created. It shows the trip as it is now.', () =>
      this.server.publish(trip),
    );
  }

  protected async revoke(link: PublishedLink): Promise<void> {
    await this.run('Link revoked.', () => this.server.revoke(link));
  }

  private async run(done: string, task: () => Promise<unknown>): Promise<void> {
    this.busy.set(true);
    this.message.set('Contacting the share server…');
    try {
      await task();
      this.message.set(done);
    } catch (error) {
      this.message.set(
        error instanceof ShareServerError || error instanceof TripDataError
          ? error.message
          : 'That did not work.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
