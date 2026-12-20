import { Component, ElementRef, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { UpdatePrompt } from './pwa/update-prompt';

@Component({
  selector: 'app-root',
  imports: [RouterLink, RouterLinkActive, RouterOutlet, UpdatePrompt],
  host: { class: 'flex h-dvh flex-col' },
  template: `
    <a
      href="#main"
      class="bg-surface-0 sr-only z-10 p-2 focus:not-sr-only focus:absolute"
      (click)="skipToContent($event)"
    >
      Skip to content
    </a>
    <header class="border-surface flex items-center justify-between gap-4 border-b px-4 py-2">
      <span class="text-primary font-semibold">Road Trip Planner</span>
      <nav aria-label="Main">
        <ul class="flex gap-4">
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
    </header>
    <app-update-prompt class="print:hidden" />
    <main #main id="main" tabindex="-1" class="min-h-0 flex-1 overflow-y-auto">
      <router-outlet />
    </main>
  `,
})
export class App {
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
