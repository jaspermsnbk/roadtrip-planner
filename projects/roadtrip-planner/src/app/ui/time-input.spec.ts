import { TestBed } from '@angular/core/testing';
import { provideTheme } from '../theme/theme';
import { TimeInput } from './time-input';

describe('TimeInput', () => {
  it('labels the field, shows the value and reports entries', async () => {
    TestBed.configureTestingModule({ providers: [provideTheme()] });
    const fixture = TestBed.createComponent(TimeInput);
    fixture.componentRef.setInput('label', 'Daily start time');
    fixture.componentRef.setInput('value', '09:00');
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const field = element.querySelector('input')!;
    expect(element.querySelector('label')!.htmlFor).toBe(field.id);
    expect(field.type).toBe('time');
    expect(field.value).toBe('09:00');

    field.value = '07:30';
    field.dispatchEvent(new Event('input'));
    expect(fixture.componentInstance.value()).toBe('07:30');

    fixture.componentRef.setInput('error', 'Enter a time.');
    await fixture.whenStable();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(element.querySelector('[role="alert"]')!.textContent).toContain('Enter a time.');
  });
});
