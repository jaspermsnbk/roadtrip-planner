import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';

describe('App', () => {
  beforeEach(() => {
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
  });

  it('redirects unknown paths to the planner', async () => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/nope');
    expect(router.url).toBe('/');
  });
});
