import { Component, inject, resource } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TripDataError, decodeShareTrip } from '@roadtrip/core';
import { SharedTrip } from './shared-trip';

/**
 * A read-only view of the trip in the URL fragment, which the browser never sends to a server. It
 * neither reads nor writes the trips saved here.
 */
@Component({
  selector: 'app-share-page',
  imports: [RouterLink, SharedTrip],
  host: { class: 'mx-auto block max-w-3xl p-4' },
  template: `
    @if (shared.hasValue()) {
      <app-shared-trip [trip]="shared.value()" />
    } @else {
      <h1 class="mb-2 text-xl font-semibold">Shared trip</h1>
      @if (shared.isLoading()) {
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

  protected readonly shared = resource({
    params: () => this.fragment() || undefined,
    loader: ({ params }) => decodeShareTrip(params),
  });

  protected message(error: Error): string {
    return error instanceof TripDataError ? error.message : 'This link could not be opened.';
  }
}
