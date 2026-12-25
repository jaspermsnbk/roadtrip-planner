import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTheme } from '../../theme/theme';
import { StorageError } from './trip-storage';
import { TripStore } from './trip-store';
import { TripSwitcher } from './trip-switcher';

describe('TripSwitcher', () => {
  it('reports a trip that cannot be created or opened and keeps the selection', async () => {
    const trips = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ];
    const store = {
      trips: signal(trips),
      trip: signal({ id: 'a' }),
      error: signal(null),
      unsaved: signal(false),
      createTrip: vi.fn().mockRejectedValue(new StorageError()),
      openTrip: vi.fn().mockRejectedValue(new Error('boom')),
    };
    TestBed.configureTestingModule({
      providers: [provideTheme(), { provide: TripStore, useValue: store }],
    });
    const fixture = TestBed.createComponent(TripSwitcher);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const alert = () => element.querySelector('[role="alert"]')?.textContent;

    [...element.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('New trip'))!
      .click();
    await vi.waitFor(() => expect(alert()).toContain('could not be saved'));

    const select = element.querySelector('select')!;
    select.value = 'b';
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(alert()).toContain('Something went wrong'));
    expect(select.value).toBe('a');
  });
});
