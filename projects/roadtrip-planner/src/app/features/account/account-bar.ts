import { Component, inject, signal } from '@angular/core';
import { Session } from './session';

/** Says on every page that the session has ended. Who is signed in is on the account page. */
@Component({
  selector: 'app-account-bar',
  host: { class: 'block', '(window:online)': 'offline.set(false)' },
  template: `
    <!-- Always present, so that the message is read out when it appears. -->
    <div aria-live="polite">
      @if (session.status() === 'expired') {
        <div class="border-surface flex flex-wrap items-center gap-3 border-b px-4 py-2 text-sm">
          <p>You are not signed in, or your session has ended. Trips in this browser are safe.</p>
          <button
            type="button"
            class="border-surface-500 min-h-8 rounded border px-3"
            (click)="signIn()"
          >
            Sign in again
          </button>
          @if (offline()) {
            <p>You are offline. Sign in once you are connected.</p>
          }
        </div>
      }
    </div>
  `,
})
export class AccountBar {
  protected readonly session = inject(Session);
  protected readonly offline = signal(false);

  protected signIn(): void {
    // A page load without a network would leave the app for the browser's error page.
    this.offline.set(!navigator.onLine);
    if (!this.offline()) this.session.signIn();
  }
}
