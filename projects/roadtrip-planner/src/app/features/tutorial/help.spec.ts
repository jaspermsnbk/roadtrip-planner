import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { Help, TUTORIAL_SEEN_COOKIE, TUTORIAL_SEEN_KEY } from './help';
import { TUTORIAL_STEPS } from './tutorial';

@Component({ template: '' })
class Blank {}

describe('Help', () => {
  // jsdom has no modal dialogs; the real behavior is covered by e2e/tutorial.spec.ts.
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });

  beforeEach(() => {
    localStorage.clear();
    document.cookie = `${TUTORIAL_SEEN_COOKIE}=; Max-Age=0; Path=/`;
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          ['', 'trips', 'share', 'print', 'join'].map((path) => ({ path, component: Blank })),
        ),
      ],
    });
  });

  async function setup(url: string) {
    const fixture = TestBed.createComponent(Help);
    await TestBed.inject(Router).navigateByUrl(url);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const find = <T extends HTMLElement>(selector: string) => element.querySelector<T>(selector);
    return {
      fixture,
      find,
      open: () => !!find<HTMLDialogElement>('dialog')?.open,
      async click(selector: string) {
        find(selector)!.click();
        await fixture.whenStable();
      },
      async go(to: string) {
        await TestBed.inject(Router).navigateByUrl(to);
        await fixture.whenStable();
      },
    };
  }

  it('opens by itself on the first visit only', async () => {
    const first = await setup('/');
    await vi.waitFor(() => expect(first.open()).toBe(true));
    expect(localStorage.getItem(TUTORIAL_SEEN_KEY)).toBe('1');
    first.fixture.destroy();

    const second = await setup('/trips');
    expect(second.open()).toBe(false);
    expect(second.find('button')?.textContent).toContain('Help');
  });

  it('remembers the first visit in a cookie, for when local storage is lost', async () => {
    const first = await setup('/');
    await vi.waitFor(() => expect(first.open()).toBe(true));
    expect(document.cookie).toContain(`${TUTORIAL_SEEN_COOKIE}=1`);
    first.fixture.destroy();

    localStorage.clear();
    const later = await setup('/trips');
    expect(later.open()).toBe(false);
  });

  it('steps through, closes, and starts over when asked again', async () => {
    localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
    const view = await setup('/');
    await view.click('button');
    await vi.waitFor(() => expect(view.open()).toBe(true));
    const title = () => view.find('h3')!.textContent;

    await view.click('.back');
    expect(title()).toContain(TUTORIAL_STEPS[0].title);
    for (const step of TUTORIAL_STEPS.slice(1)) {
      await view.click('.next');
      expect(title()).toContain(step.title);
    }
    await view.click('.back');
    expect(title()).toContain(TUTORIAL_STEPS.at(-2)!.title);
    await view.click('.next');
    await view.click('.next');
    expect(view.open()).toBe(false);

    await view.click('button');
    expect(view.open()).toBe(true);
    expect(title()).toContain(TUTORIAL_STEPS[0].title);
    await view.click('.close');
    expect(view.open()).toBe(false);
  });

  it('stays away from the share view, the print page and invites', async () => {
    const view = await setup('/share#1.abc');
    expect(view.find('button')).toBeNull();
    expect(view.open()).toBe(false);
    await view.go('/print');
    expect(view.open()).toBe(false);
    await view.go('/join');
    expect(view.open()).toBe(false);
    expect(localStorage.getItem(TUTORIAL_SEEN_KEY)).toBeNull();

    // The first visit to any other page still counts, and leaving for one of these closes it.
    await view.go('/');
    await vi.waitFor(() => expect(view.open()).toBe(true));
    await view.go('/share');
    expect(view.open()).toBe(false);
  });
});
