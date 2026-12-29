import { Component, ElementRef, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { AccountBar } from './features/account/account-bar';
import { Session } from './features/account/session';
import { VersionButton } from './features/about/version-button';
import { Help } from './features/tutorial/help';
import { UpdatePrompt } from './pwa/update-prompt';

@Component({
  selector: 'app-root',
  imports: [
    AccountBar,
    Help,
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
    UpdatePrompt,
    VersionButton,
  ],
  host: { class: 'flex h-dvh flex-col' },
  template: `
    <a
      href="#main"
      class="bg-surface-0 sr-only z-10 p-2 focus:not-sr-only focus:absolute"
      (click)="skipToContent($event)"
    >
      Skip to content
    </a>
    <header
      class="border-surface flex items-center justify-between gap-2 border-b px-3 py-2 sm:gap-4 sm:px-4"
    >
      <div>
        <span class="text-primary font-semibold">Road Trip Planner</span>
        <app-version-button />
      </div>
      <nav class="ml-auto" aria-label="Main">
        <ul class="flex gap-3 sm:gap-4">
          <li>
            <a
              routerLink="/"
              routerLinkActive="underline"
              ariaCurrentWhenActive="page"
              [routerLinkActiveOptions]="{ exact: true }"
              >Planner</a
            >
          </li>
          <li>
            <a routerLink="/trips" routerLinkActive="underline" ariaCurrentWhenActive="page"
              >Trips</a
            >
          </li>
        </ul>
      </nav>
      <app-help />
      @if (session.server) {
        <a routerLink="/account" routerLinkActive="underline" ariaCurrentWhenActive="page"
          >Account</a
        >
      }
    </header>
    <app-account-bar class="print:hidden" />
    <app-update-prompt class="print:hidden" />
    <!-- Positioned, so that sr-only text cannot make the page scroll: see the planner's panel. -->
    <main #main id="main" tabindex="-1" class="relative min-h-0 flex-1 overflow-y-auto">
      <router-outlet />
    </main>
  `,
})
export class App {
  protected readonly session = inject(Session);
  private readonly main = viewChild.required<ElementRef<HTMLElement>>('main');

  constructor() {
    let lastPath: string | undefined;
    inject(Router)
      .events.pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(({ id, urlAfterRedirects }) => {
        const path = urlAfterRedirects.split(/[?#]/)[0];
        // Move focus to a new page, but not on first load (id 1) or query/fragment changes.
        if (id > 1 && path !== lastPath) {
          this.main().nativeElement.focus();
        }
        lastPath = path;
      });
  }

  /** `href="#main"` alone would resolve against `<base>` and navigate away. */
  protected skipToContent(event: Event): void {
    event.preventDefault();
    this.main().nativeElement.focus();
  }
}
