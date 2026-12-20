import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';
import { TUTORIAL_SEEN_KEY } from './features/tutorial/help';

describe('App', () => {
  beforeEach(() => {
    // Keeps the first-visit tutorial out of these tests.
    localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
    TestBed.configureTestingModule({ providers: [provideRouter(routes)] });
  });

  it('renders the header, navigation and main landmark', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('header')?.textContent).toContain('Road Trip Planner');
    expect(element.querySelectorAll('nav a')).toHaveLength(2);
    expect(element.querySelector('main')).not.toBeNull();
  });

  it('lazy-loads every page route', async () => {
    for (const route of routes.filter((r) => r.loadComponent)) {
      expect(await route.loadComponent!()).toBeTruthy();
    }
    // Compiling every page can take longer than the default on a loaded machine.
  }, 30_000);

  it('moves focus on path changes only', async () => {
    @Component({ template: '' })
    class Blank {}
    const router = TestBed.inject(Router);
    router.resetConfig(['', 'trips'].map((path) => ({ path, component: Blank })));
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const focus = vi.spyOn((fixture.nativeElement as HTMLElement).querySelector('main')!, 'focus');

    await router.navigateByUrl('/');
    expect(focus).not.toHaveBeenCalled();
    await router.navigateByUrl('/trips');
    expect(focus).toHaveBeenCalledTimes(1);
    await router.navigateByUrl('/trips?sort=name');
    await router.navigateByUrl('/trips?sort=name#top');
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('redirects unknown paths to the planner', async () => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/nope');
    expect(router.url).toBe('/');
  });
});
