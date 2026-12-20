import { inputBinding, outputBinding, signal, twoWayBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTheme } from '../theme/theme';
import { Autocomplete } from './autocomplete';

describe('Autocomplete', () => {
  it('is a combobox whose options can be chosen by keyboard or pointer', async () => {
    TestBed.configureTestingModule({ providers: [provideTheme()] });
    const query = signal('');
    const chosen: string[] = [];
    const options = ['Moab', 'Monticello'];
    const fixture = TestBed.createComponent(Autocomplete<string>, {
      bindings: [
        inputBinding('label', () => 'Search'),
        inputBinding('options', () => options),
        twoWayBinding('query', query),
        outputBinding<string>('selected', (value) => chosen.push(value)),
      ],
    });
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const input = element.querySelector('input')!;
    const press = async (key: string) => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key }));
      await fixture.whenStable();
    };
    expect(element.querySelector('label')!.htmlFor).toBe(input.id);
    expect(input.getAttribute('aria-expanded')).toBe('false');

    input.value = 'Mo';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(query()).toBe('Mo');
    expect(input.getAttribute('aria-expanded')).toBe('true');

    await press('ArrowUp');
    const active = () => element.querySelector(`#${input.getAttribute('aria-activedescendant')}`);
    expect(active()?.textContent?.trim()).toBe('Monticello');
    await press('ArrowDown');
    expect(active()?.textContent?.trim()).toBe('Moab');
    await press('Enter');
    expect(chosen).toEqual(['Moab']);
    expect(input.getAttribute('aria-expanded')).toBe('false');

    await press('ArrowDown');
    element.querySelectorAll('li')[1].click();
    expect(chosen).toEqual(['Moab', 'Monticello']);

    await press('Escape');
    expect(query()).toBe('');
  });
});
