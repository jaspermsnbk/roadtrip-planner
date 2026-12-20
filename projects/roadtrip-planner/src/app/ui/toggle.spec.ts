import { inputBinding, signal, twoWayBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Toggle } from './toggle';

describe('Toggle', () => {
  it('is a labelled switch bound to checked', async () => {
    const checked = signal(true);
    const fixture = TestBed.createComponent(Toggle, {
      bindings: [inputBinding('label', () => 'Loop'), twoWayBinding('checked', checked)],
    });
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const input = element.querySelector('input')!;
    expect(element.querySelector('label')!.textContent).toContain('Loop');
    expect(input.getAttribute('role')).toBe('switch');
    expect(input.checked).toBe(true);

    input.click();
    expect(checked()).toBe(false);
  });
});
