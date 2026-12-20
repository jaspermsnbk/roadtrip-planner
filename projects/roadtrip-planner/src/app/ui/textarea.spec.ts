import { inputBinding, outputBinding, signal, twoWayBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTheme } from '../theme/theme';
import { Textarea } from './textarea';

describe('Textarea', () => {
  it('labels the field, binds its value, reports blur and describes errors', async () => {
    TestBed.configureTestingModule({ providers: [provideTheme()] });
    const value = signal('Line one');
    const error = signal<string | null>(null);
    let touched = 0;
    const fixture = TestBed.createComponent(Textarea, {
      bindings: [
        inputBinding('label', () => 'Note'),
        inputBinding('error', error),
        twoWayBinding('value', value),
        outputBinding('touch', () => touched++),
      ],
    });
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const field = element.querySelector('textarea')!;
    expect(element.querySelector('label')!.htmlFor).toBe(field.id);
    expect(field.value).toBe('Line one');

    field.value = 'Line one\nLine two';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('blur'));
    expect(value()).toBe('Line one\nLine two');
    expect(touched).toBe(1);

    error.set('Too long.');
    await fixture.whenStable();
    const described = element.querySelector(`#${field.getAttribute('aria-describedby')}`);
    expect(described?.textContent).toContain('Too long.');
    expect(field.getAttribute('aria-invalid')).toBe('true');
  });
});
