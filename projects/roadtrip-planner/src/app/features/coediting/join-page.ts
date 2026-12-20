import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Button } from '../../ui/button';
import { InputText } from '../../ui/input-text';
import { ShareServer, ShareServerError } from '../share/share-server';
import { CoEditing, parseInvite, type Invite } from './co-editing';
import { MAX_EDITOR_NAME } from './protocol';

/**
 * Where an invite link lands. The key is in the fragment, which the browser never sends to a server,
 * and no server is contacted until the visitor agrees.
 */
@Component({
  selector: 'app-join-page',
  imports: [Button, InputText, RouterLink],
  host: { class: 'mx-auto block max-w-xl p-4' },
  template: `
    <h1 class="mb-2 text-xl font-semibold">Edit a trip together</h1>
    @if (invite(); as invite) {
      @if (server(); as server) {
        <p class="mb-2 break-words">
          You are invited to edit a trip stored on the server {{ server }}. Join only if you trust
          whoever sent the link: that server will see your network address and your changes to this
          trip. A copy of the trip is saved in this browser.
        </p>
        <form class="flex flex-col items-start gap-2" (submit)="join($event, invite, server)">
          <app-input-text
            class="w-full"
            label="Your name, shown to others"
            [maxLength]="nameLimit"
            [value]="coEditing.name()"
            (valueChange)="coEditing.setName($event)"
          />
          <app-button label="Join and edit" type="submit" [disabled]="busy()" />
        </form>
        <p role="status" class="mt-2">{{ busy() ? 'Joining…' : '' }}</p>
        @if (problem()) {
          <p role="alert" class="mb-2">{{ problem() }}</p>
        }
      } @else {
        <p role="alert" class="mb-2">This invite needs a share server, and none is set up here.</p>
      }
    } @else {
      <p class="mb-2">There is no invite in this address. Open the whole link you were sent.</p>
    }
    <a routerLink="/" class="text-primary underline">Go to the planner</a>
  `,
})
export default class JoinPage {
  protected readonly coEditing = inject(CoEditing);
  private readonly shareServer = inject(ShareServer);
  private readonly router = inject(Router);
  private readonly fragment = toSignal(inject(ActivatedRoute).fragment);

  protected readonly nameLimit = MAX_EDITOR_NAME;
  protected readonly invite = computed(() => parseInvite(this.fragment() ?? ''));
  protected readonly server = computed(
    () => this.invite()?.server ?? this.shareServer.configuredAddress,
  );
  protected readonly busy = signal(false);
  protected readonly problem = linkedSignal({ source: this.fragment, computation: () => '' });

  protected async join(event: Event, invite: Invite, server: string): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    this.busy.set(true);
    this.problem.set('');
    try {
      await this.coEditing.join(server, invite);
      // Replaced, so that going back does not return to the address holding the key.
      await this.router.navigateByUrl('/', { replaceUrl: true });
    } catch (error) {
      this.problem.set(
        error instanceof ShareServerError ? error.message : 'The trip could not be joined.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
