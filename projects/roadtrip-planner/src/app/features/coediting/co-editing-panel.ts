import { Component, DOCUMENT, computed, inject, linkedSignal, signal } from '@angular/core';
import { Button } from '../../ui/button';
import { InputText } from '../../ui/input-text';
import { ShareServer, ShareServerError } from '../share/share-server';
import { TripStore } from '../trips/trip-store';
import { CoEditing, type RoomLink } from './co-editing';
import { MAX_EDITOR_NAME } from './protocol';
import type { SyncStatus } from './sync-session';

const SHOWN = 10;
const time = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const STATUS: Record<SyncStatus, string> = {
  connecting: 'Connecting to the share server…',
  synced: 'Up to date. Changes appear for everyone within seconds.',
  offline:
    'The share server cannot be reached or is busy. Your changes are kept here and sent later.',
  gone: 'This trip is no longer shared. Your copy stays in this browser.',
  rejected:
    'Syncing stopped: the trip is too large or could not be read. Your copy stays in this browser.',
};

/** Invites others to edit the open trip, and lists who changed what. */
@Component({
  selector: 'app-co-editing-panel',
  imports: [Button, InputText],
  host: { class: 'mt-4 block' },
  template: `
    <details [open]="!!coEditing.link()">
      <summary class="cursor-pointer text-sm font-medium">Edit together (optional)</summary>
      <p class="text-muted-color my-2 text-sm">
        Anyone with the invite link can change this trip, including notes, links and costs. The trip
        is stored on the share server, and whoever runs it can read it.
      </p>
      @if (coEditing.link() || server.address()) {
        <app-input-text
          class="mb-2 w-full"
          label="Your name, shown to others"
          [maxLength]="nameLimit"
          [value]="coEditing.name()"
          (valueChange)="coEditing.setName($event)"
        />
      }
      @if (coEditing.link(); as link) {
        <label for="invite-link" class="block text-sm font-medium">Invite link</label>
        <input
          #field
          id="invite-link"
          type="text"
          readonly
          class="border-surface-500 my-1 w-full rounded border p-2 text-sm"
          [value]="coEditing.inviteLink(link)"
          (focus)="field.select()"
        />
        <div class="flex flex-wrap gap-2">
          <app-button label="Copy invite link" variant="secondary" (pressed)="copy(link, field)" />
          @if (link.owner) {
            <app-button
              label="Stop sharing"
              variant="secondary"
              [disabled]="busy()"
              (pressed)="stop()"
            />
          } @else {
            <app-button label="Leave" variant="secondary" (pressed)="leave()" />
          }
        </div>
      } @else if (server.address()) {
        <app-button
          label="Start editing together"
          [disabled]="busy() || !store.trip()"
          (pressed)="start()"
        />
      } @else {
        <p class="text-sm">To edit together, set a share server address under “Share server”.</p>
      }
      <p role="status" class="mt-2 text-sm empty:mt-0">{{ statusText() }}</p>
      <p role="status" class="text-sm">{{ message() }}</p>
      <div role="log" aria-label="Recent changes">
        @if (recent().length) {
          <h3 class="mt-2 text-sm font-medium">Recent changes</h3>
          <ol class="flex flex-col gap-1">
            @for (entry of recent(); track entry.at + entry.name + entry.text) {
              <li class="text-sm break-words">
                <span class="font-medium">{{ entry.name }}</span> {{ entry.text }}
                <span class="text-muted-color block text-xs">{{ when(entry.at) }}</span>
              </li>
            }
          </ol>
        }
      </div>
    </details>
  `,
})
export class CoEditingPanel {
  protected readonly coEditing = inject(CoEditing);
  protected readonly server = inject(ShareServer);
  protected readonly store = inject(TripStore);
  private readonly document = inject(DOCUMENT);

  protected readonly nameLimit = MAX_EDITOR_NAME;
  protected readonly busy = signal(false);
  private readonly tripId = computed(() => this.store.trip()?.id);
  /** About the open trip only. */
  protected readonly message = linkedSignal({ source: this.tripId, computation: () => '' });
  protected readonly statusText = computed(() => {
    const status = this.coEditing.status();
    return status ? STATUS[status] : '';
  });
  protected readonly recent = computed(() => this.coEditing.activity().slice(-SHOWN).reverse());

  protected when(at: string): string {
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? at : time.format(date);
  }

  protected start(): Promise<void> {
    return this.run(() => this.coEditing.start());
  }

  protected stop(): Promise<void> {
    const id = this.tripId()!;
    return this.run(() => this.coEditing.stop(id), 'Sharing stopped.');
  }

  protected leave(): void {
    this.coEditing.leave(this.tripId()!);
    this.message.set('You left. Your copy stays in this browser.');
  }

  protected async copy(link: RoomLink, field: HTMLInputElement): Promise<void> {
    try {
      // Missing on pages served over plain http.
      await this.document.defaultView!.navigator.clipboard.writeText(
        this.coEditing.inviteLink(link),
      );
      this.message.set('Invite link copied.');
    } catch {
      field.focus();
      field.select();
      this.message.set('Copying is not available. The link is selected: copy it yourself.');
    }
  }

  private async run(task: () => Promise<void>, done = ''): Promise<void> {
    this.busy.set(true);
    this.message.set('');
    try {
      await task();
      this.message.set(done);
    } catch (error) {
      this.message.set(error instanceof ShareServerError ? error.message : 'That did not work.');
    } finally {
      this.busy.set(false);
    }
  }
}
