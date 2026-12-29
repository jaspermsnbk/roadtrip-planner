import { Component, computed, DOCUMENT, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Tutorial } from './tutorial';

export const TUTORIAL_SEEN_KEY = 'roadtrip:tutorial-seen';
/** Also kept as a cookie for a year, so a browser that drops local storage between sessions still remembers. */
export const TUTORIAL_SEEN_COOKIE = 'roadtrip-tutorial-seen';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** Pages for reading or paper, and invitations, which get no tutorial and no button for it. */
const WITHOUT_TUTORIAL = ['/share', '/print', '/join'];

/**
 * The header's Help button. Opens the tutorial, and does so by itself on the first visit.
 * The tutorial is loaded only when it is first opened.
 */
@Component({
  selector: 'app-help',
  imports: [Tutorial],
  host: { class: 'contents print:hidden' },
  template: `
    @if (available()) {
      <button
        type="button"
        class="border-surface-500 min-h-8 rounded border px-2"
        aria-haspopup="dialog"
        (click)="visible.set(true)"
      >
        Help
      </button>
    }
    @defer (when visible()) {
      <app-tutorial [(visible)]="visible" />
    }
  `,
})
export class Help {
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);

  protected readonly visible = signal(false);
  /** False until the first page is known: it may be one without the tutorial. */
  protected readonly available = computed(() => {
    const navigation = this.router.lastSuccessfulNavigation();
    if (!navigation) return false;
    const url = (navigation.finalUrl ?? navigation.extractedUrl).toString();
    return !WITHOUT_TUTORIAL.includes(url.split(/[?#]/)[0]);
  });

  constructor() {
    let firstVisit = !this.seen();
    effect(() => {
      const available = this.available();
      untracked(() => {
        if (!available) {
          this.visible.set(false);
        } else if (firstVisit) {
          firstVisit = false;
          this.markSeen();
          this.visible.set(true);
        }
      });
    });
  }

  private seen(): boolean {
    const document = this.document;
    if (document.cookie.split('; ').includes(`${TUTORIAL_SEEN_COOKIE}=1`)) return true;
    try {
      return !!document.defaultView?.localStorage.getItem(TUTORIAL_SEEN_KEY);
    } catch {
      // Storage is blocked.
      return false;
    }
  }

  private markSeen(): void {
    const secure = this.document.defaultView?.location.protocol === 'https:' ? '; Secure' : '';
    // Stays in the browser: nothing is sent to a server that does not read it.
    this.document.cookie = `${TUTORIAL_SEEN_COOKIE}=1; Max-Age=${COOKIE_MAX_AGE}; Path=/; SameSite=Lax${secure}`;
    try {
      this.document.defaultView?.localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
    } catch {
      // Storage is blocked or full: the cookie still remembers.
    }
  }
}
