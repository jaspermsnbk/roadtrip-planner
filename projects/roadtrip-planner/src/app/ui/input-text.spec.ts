import { inputBinding, signal, twoWayBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTheme } from '../theme/theme';
import { InputText } from './input-text';

describe('InputText', () => {
  it('labels the field, binds its value and describes errors', async () => {
    TestBed.configureTestingModule({ providers: [provideTheme()] });
    const value = signal('Moab');
    const error = signal<string | null>(null);
    const fixture = TestBed.createComponent(InputText, {
      bindings: [
        inputBinding('label', () => 'Name'),
        inputBinding('error', error),
        twoWayBinding('value', value),
      ],
    });
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const input = element.querySelector('input')!;
    expect(element.querySelector('label')!.htmlFor).toBe(input.id);
    expect(input.value).toBe('Moab');

    input.value = 'Zion';
    input.dispatchEvent(new Event('input'));
    expect(value()).toBe('Zion');

    error.set('Enter a name.');
    await fixture.whenStable();
    const described = element.querySelector(`#${input.getAttribute('aria-describedby')}`);
    expect(described?.textContent).toContain('Enter a name.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });
});
