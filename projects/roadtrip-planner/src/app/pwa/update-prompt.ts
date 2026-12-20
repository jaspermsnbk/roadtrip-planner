import { Component, DOCUMENT, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SwUpdate } from '@angular/service-worker';

/** How often an app left open asks whether a new version is out, at most. */
const CHECK_EVERY_MS = 60 * 60 * 1000;

/**
 * Offers a reload once the service worker has a new version ready, or can no longer serve the one
 * running. Nothing reloads by itself.
 */
@Component({
  selector: 'app-update-prompt',
  host: { class: 'block' },
  template: `
    <!-- Always present, so that the offer is read out when it appears. -->
    <div aria-live="polite">
      @if (message(); as message) {
        <div class="border-surface flex flex-wrap items-center gap-3 border-b px-4 py-2 text-sm">
          <p>{{ message }}</p>
          <button
            type="button"
            class="border-surface-500 min-h-8 rounded border px-3"
            (click)="reload()"
          >
            Reload
          </button>
        </div>
      }
    </div>
  `,
})
export class UpdatePrompt {
  private readonly document = inject(DOCUMENT);
  protected readonly message = signal('');

  constructor() {
    const updates = inject(SwUpdate, { optional: true });
    if (!updates?.isEnabled) return;
    updates.versionUpdates.pipe(takeUntilDestroyed()).subscribe(({ type }) => {
      if (type === 'VERSION_READY') this.message.set('A new version of the app is ready.');
    });
    updates.unrecoverable.pipe(takeUntilDestroyed()).subscribe(() => {
      this.message.set('The app needs to be reloaded to keep working.');
    });

    // The browser only looks for one when a page loads, which an installed app may not do for days.
    let checked = Date.now();
    const check = () => {
      if (this.document.visibilityState !== 'visible') return;
      if (Date.now() - checked < CHECK_EVERY_MS) return;
      checked = Date.now();
      updates.checkForUpdate().catch(() => undefined);
    };
    this.document.addEventListener('visibilitychange', check);
    inject(DestroyRef).onDestroy(() =>
      this.document.removeEventListener('visibilitychange', check),
    );
  }

  protected reload(): void {
    this.document.location.reload();
  }
}
