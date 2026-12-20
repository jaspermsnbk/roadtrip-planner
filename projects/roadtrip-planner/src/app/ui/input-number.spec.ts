import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form, FormField } from '@angular/forms/signals';
import { provideTheme } from '../theme/theme';
import { InputNumber } from './input-number';

@Component({
  imports: [FormField, InputNumber],
  template: `<app-input-number label="MPG" [formField]="field" />`,
})
class Host {
  readonly model = signal<{ mpg: number | null }>({ mpg: 25 });
  readonly field = form(this.model).mpg;
}

describe('InputNumber', () => {
  it('is labelled, binds numbers and treats an empty field as null', async () => {
    TestBed.configureTestingModule({ providers: [provideTheme()] });
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const input = element.querySelector('input')!;
    const mpg = () => fixture.componentInstance.model().mpg;
    expect(element.querySelector('label')!.htmlFor).toBe(input.id);
    expect(input.value).toBe('25');

    const touched = () => fixture.componentInstance.field().touched();
    expect(touched()).toBe(false);
    input.dispatchEvent(new Event('blur'));
    expect(touched()).toBe(true);

    input.value = '31.5';
    input.dispatchEvent(new Event('input'));
    expect(mpg()).toBe(31.5);
    input.value = '';
    input.dispatchEvent(new Event('input'));
    expect(mpg()).toBeNull();

    fixture.componentInstance.model.set({ mpg: 40 });
    await fixture.whenStable();
    expect(input.value).toBe('40');
  });
});
