import { Component, computed, inject, linkedSignal, resource } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TripDataError, decodeShareTrip } from '@roadtrip/core';
import { Button } from '../../ui/button';
import { ShareServer, ShareServerError, parseServerFragment } from './share-server';
import { SharedTrip } from './shared-trip';

/**
 * A read-only view of the trip in the URL fragment, which the browser never sends to a server, or of
 * the trip a share server holds under the id there. It neither reads nor writes the trips saved here.
 */
@Component({
  selector: 'app-share-page',
  imports: [Button, RouterLink, SharedTrip],
  host: { class: 'mx-auto block max-w-3xl p-4' },
  template: `
    @if (shared.hasValue()) {
      <app-shared-trip [trip]="shared.value()" />
    } @else {
      <h1 class="mb-2 text-xl font-semibold">Shared trip</h1>
      @if (unknownServer(); as server) {
        <p class="mb-2 break-words">
          This trip is stored on the server {{ server }}. Open it only if you trust whoever sent the
          link: that server will see your network address.
        </p>
        <app-button class="mb-2 block" label="Open trip" (pressed)="allowed.set(true)" />
        <a routerLink="/" class="text-primary underline">Plan your own trip</a>
      } @else if (shared.isLoading()) {
        <p role="status">Opening the trip…</p>
      } @else {
        @if (shared.error(); as error) {
          <p role="alert" class="mb-2">{{ message(error) }}</p>
          <p class="mb-2">Ask the sender for a new link.</p>
        } @else {
          <p class="mb-2">There is no trip in this address. Open the whole link you were sent.</p>
        }
        <a routerLink="/" class="text-primary underline">Plan your own trip</a>
      }
    }
  `,
})
export default class SharePage {
  private readonly fragment = toSignal(inject(ActivatedRoute).fragment);
  private readonly shareServer = inject(ShareServer);

  private readonly stored = computed(() => {
    const link = parseServerFragment(this.fragment() ?? '');
    return link && { id: link.id, server: link.server ?? this.shareServer.address() };
  });
  /** The reader's consent to contact the server in this link; a new link asks again. */
  protected readonly allowed = linkedSignal({ source: this.fragment, computation: () => false });
  protected readonly unknownServer = computed(() => {
    const server = this.stored()?.server;
    return server && !this.shareServer.trusts(server) && !this.allowed() ? server : null;
  });

  protected readonly shared = resource({
    params: () => (this.unknownServer() ? undefined : this.fragment() || undefined),
    loader: ({ params }) => {
      const stored = this.stored();
      if (!stored) return decodeShareTrip(params);
      if (!stored.server) {
        throw new ShareServerError('This link needs a share server, and none is set up here.');
      }
      return this.shareServer.open(stored.server, stored.id);
    },
  });

  protected message(error: Error): string {
    return error instanceof TripDataError || error instanceof ShareServerError
      ? error.message
      : 'This link could not be opened.';
  }
}
