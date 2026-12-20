import { Component, DOCUMENT, ElementRef, inject, linkedSignal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TripDataError, encodeShareTrip, type Trip } from '@roadtrip/core';
import { Button } from '../../ui/button';
import { Panel } from '../../ui/panel';
import { CoEditingPanel } from '../coediting/co-editing-panel';
import { TripStore } from '../trips/trip-store';
import { ShareServerPanel } from './share-server-panel';

/** Past this, some chat and mail apps cut links off. */
const LONG_LINK = 2000;
/** Chrome opens nothing longer. */
const MAX_LINK = 2_000_000;

interface ShareState {
  readonly link?: { readonly url: string; readonly data: string };
  readonly message: string;
}

/** Planner slot: makes a link holding the whole open trip. */
@Component({
  selector: 'app-share-panel',
  imports: [Button, CoEditingPanel, Panel, RouterLink, ShareServerPanel],
  template: `
    <app-panel heading="Share">
      <p class="text-muted-color mb-2 text-sm">
        The link holds the whole trip, including notes, links and costs. Anyone who has it can read
        it, and it cannot be revoked. Later changes need a new link.
      </p>
      <app-button label="Create share link" [disabled]="!hasStops()" (pressed)="create()" />
      @if (!hasStops()) {
        <p class="text-muted-color mt-2 text-sm">Add a stop to share this trip.</p>
      }
      <p role="status" class="mt-2 text-sm empty:mt-0">{{ state().message }}</p>
      @if (state().link; as link) {
        <label for="share-link" class="mt-2 block text-sm font-medium">Share link</label>
        <input
          #field
          id="share-link"
          type="text"
          readonly
          class="border-surface-500 mb-2 w-full rounded border p-2 text-sm"
          [value]="link.url"
          (focus)="field.select()"
        />
        @if (link.url.length > longLink) {
          <p class="mb-2 text-sm">
            This link is {{ link.url.length.toLocaleString('en-US') }} characters long. Some apps
            cut long links off, so check that it arrives whole.
          </p>
        }
        <div class="flex flex-wrap items-center gap-4">
          <app-button label="Copy link" variant="secondary" (pressed)="copy(link)" />
          <a class="text-primary text-sm underline" routerLink="/share" [fragment]="link.data">
            Open read-only view
          </a>
        </div>
      }
      <app-share-server-panel />
      <app-co-editing-panel />
    </app-panel>
  `,
})
export class SharePanel {
  private readonly store = inject(TripStore);
  private readonly document = inject(DOCUMENT);
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');

  protected readonly longLink = LONG_LINK;
  protected readonly hasStops = () => !!this.store.trip()?.stops.length;
  /** Cleared by any change to the trip, so that a stale link is never offered. */
  protected readonly state = linkedSignal<Trip | null, ShareState>({
    source: this.store.trip,
    computation: () => ({ message: '' }),
  });

  protected async create(): Promise<void> {
    const trip = this.store.trip();
    if (!trip) return;
    let state: ShareState;
    try {
      const data = await encodeShareTrip(trip);
      const url = `${new URL('share', this.document.baseURI).href}#${data}`;
      state =
        url.length > MAX_LINK
          ? { message: 'This trip is too long for a link. Export a backup from Trips instead.' }
          : { message: 'Link ready.', link: { url, data } };
    } catch (error) {
      state = {
        message: error instanceof TripDataError ? error.message : 'The link could not be created.',
      };
    }
    // The trip may have changed while it was being encoded.
    this.state.set(
      this.store.trip() === trip
        ? state
        : { message: 'The trip changed while the link was being made. Create it again.' },
    );
  }

  protected async copy(link: NonNullable<ShareState['link']>): Promise<void> {
    let message = 'Link copied.';
    try {
      // Missing on pages served over plain http.
      await this.document.defaultView!.navigator.clipboard.writeText(link.url);
    } catch {
      this.field()?.nativeElement.focus();
      this.field()?.nativeElement.select();
      message = 'Copying is not available. The link is selected: copy it yourself.';
    }
    if (this.state().link === link) this.state.set({ link, message });
  }
}
