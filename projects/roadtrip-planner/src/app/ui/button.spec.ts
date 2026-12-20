import { inputBinding, outputBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTheme } from '../theme/theme';
import { Button } from './button';

describe('Button', () => {
  it('renders its label and accessible name, and emits presses', async () => {
    TestBed.configureTestingModule({ providers: [provideTheme()] });
    const pressed = vi.fn();
    const fixture = TestBed.createComponent(Button, {
      bindings: [
        inputBinding('label', () => 'Remove'),
        inputBinding('ariaLabel', () => 'Remove Moab'),
        outputBinding('pressed', pressed),
      ],
    });
    await fixture.whenStable();
    const button = (fixture.nativeElement as HTMLElement).querySelector('button')!;
    expect(button.textContent).toContain('Remove');
    expect(button.getAttribute('aria-label')).toBe('Remove Moab');
    button.click();
    expect(pressed).toHaveBeenCalledOnce();
  });
});
