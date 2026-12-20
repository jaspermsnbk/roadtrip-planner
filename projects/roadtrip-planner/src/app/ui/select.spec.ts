import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form, FormField } from '@angular/forms/signals';
import { Select } from './select';

@Component({
  imports: [FormField, Select],
  template: `<app-select label="Category" [options]="options" [formField]="field" />`,
})
class Host {
  readonly options = [
    { value: 'food', label: 'Food' },
    { value: 'lodging', label: 'Lodging' },
  ];
  readonly model = signal('lodging');
  readonly field = form(this.model);
}

describe('Select', () => {
  it('is labelled and works with a Signal Forms field', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const select = element.querySelector('select')!;
    expect(element.querySelector('label')!.htmlFor).toBe(select.id);
    expect(select.value).toBe('lodging');

    const touched = () => fixture.componentInstance.field().touched();
    expect(touched()).toBe(false);
    select.dispatchEvent(new Event('blur'));
    expect(touched()).toBe(true);

    select.value = 'food';
    select.dispatchEvent(new Event('change'));
    expect(fixture.componentInstance.model()).toBe('food');
  });
});
