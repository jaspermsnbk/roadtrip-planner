import { TestBed } from '@angular/core/testing';
import { SwUpdate, type VersionEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { UpdatePrompt } from './update-prompt';

async function render(isEnabled: boolean) {
  const versionUpdates = new Subject<VersionEvent>();
  const unrecoverable = new Subject<unknown>();
  const checkForUpdate = vi.fn().mockResolvedValue(false);
  TestBed.configureTestingModule({
    providers: [
      {
        provide: SwUpdate,
        useValue: { isEnabled, versionUpdates, unrecoverable, checkForUpdate },
      },
    ],
  });
  const fixture = TestBed.createComponent(UpdatePrompt);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  return { fixture, element, versionUpdates, unrecoverable, checkForUpdate };
}

describe('UpdatePrompt', () => {
  it('offers a reload once a new version is ready, not before', async () => {
    const { fixture, element, versionUpdates } = await render(true);
    versionUpdates.next({ type: 'VERSION_DETECTED', version: { hash: 'b' } });
    await fixture.whenStable();
    expect(element.textContent!.trim()).toBe('');

    versionUpdates.next({
      type: 'VERSION_READY',
      currentVersion: { hash: 'a' },
      latestVersion: { hash: 'b' },
    });
    await fixture.whenStable();
    expect(element.querySelector('[aria-live]')!.textContent).toContain('new version');
    expect(element.querySelector('button')!.textContent!.trim()).toBe('Reload');
  });

  it('offers a reload when the running version can no longer be served', async () => {
    const { fixture, element, unrecoverable } = await render(true);
    unrecoverable.next({});
    await fixture.whenStable();
    expect(element.textContent).toContain('needs to be reloaded');
  });

  it('looks for a new version when the app is shown again after a while', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { checkForUpdate } = await render(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(checkForUpdate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2 * 60 * 60 * 1000);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('does nothing without a service worker', async () => {
    const { element } = await render(false);
    expect(element.textContent!.trim()).toBe('');
  });
});
