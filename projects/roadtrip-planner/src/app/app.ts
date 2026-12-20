import { Component, ElementRef, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';

@Component({
  selector: 'app-root',
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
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
    <main #main id="main" tabindex="-1" class="min-h-0 flex-1 overflow-y-auto">
      <router-outlet />
    </main>
  `,
})
export class App {
  private readonly main = viewChild.required<ElementRef<HTMLElement>>('main');

  constructor() {
    // Move focus to the new page on navigation, but not on first load.
    inject(Router)
      .events.pipe(
        // Id 1 is the initial navigation. Counting events would miss a click that cancels it.
        filter((event) => event instanceof NavigationEnd && event.id > 1),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.main().nativeElement.focus());
  }

  /** `href="#main"` alone would resolve against `<base>` and navigate away. */
  protected skipToContent(event: Event): void {
    event.preventDefault();
    this.main().nativeElement.focus();
  }
}
