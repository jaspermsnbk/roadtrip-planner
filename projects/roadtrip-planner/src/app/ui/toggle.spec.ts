import { Component, inputBinding, signal, twoWayBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form, FormField } from '@angular/forms/signals';
import { Toggle } from './toggle';

@Component({
  imports: [FormField, Toggle],
  template: `<app-toggle label="Loop" [formField]="field" />`,
})
class Host {
  readonly model = signal(false);
  readonly field = form(this.model);
}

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

  it('works with a Signal Forms field and marks it touched on blur', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const input = (fixture.nativeElement as HTMLElement).querySelector('input')!;
    const { field, model } = fixture.componentInstance;
    input.click();
    expect(model()).toBe(true);
    expect(field().touched()).toBe(false);
    input.dispatchEvent(new Event('blur'));
    expect(field().touched()).toBe(true);
  });
});
