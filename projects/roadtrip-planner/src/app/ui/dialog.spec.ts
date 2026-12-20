import { inputBinding, signal, twoWayBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Dialog } from './dialog';

describe('Dialog', () => {
  // jsdom has no modal dialogs; the real behavior is covered by e2e/trips.spec.ts.
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });

  it('opens and closes with `visible`, and is named by its header', async () => {
    const visible = signal(false);
    const fixture = TestBed.createComponent(Dialog, {
      bindings: [inputBinding('header', () => 'Rename trip'), twoWayBinding('visible', visible)],
    });
    await fixture.whenStable();
    const dialog = (fixture.nativeElement as HTMLElement).querySelector('dialog')!;
    expect(dialog.open).toBeFalsy();

    visible.set(true);
    await fixture.whenStable();
    expect(dialog.open).toBe(true);
    const title = dialog.querySelector(`#${dialog.getAttribute('aria-labelledby')}`);
    expect(title?.textContent).toContain('Rename trip');

    dialog.close();
    expect(visible()).toBe(false);
  });
});
