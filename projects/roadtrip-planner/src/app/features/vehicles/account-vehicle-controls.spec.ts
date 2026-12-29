import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Session } from '../account/session';
import { AccountVehicleControls } from './account-vehicle-controls';
import { AccountVehicles } from './account-vehicles';

describe('AccountVehicleControls', () => {
  const notices = signal([{ id: 'n1', user: 'ada', text: 'Both versions are kept.' }]);
  const dismissed: string[] = [];
  const linked: string[] = [];
  let state: { state: string; message: string };

  function render() {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AccountVehicles,
          useValue: {
            available: true,
            notices,
            status: () => state,
            dismiss: (id: string) => dismissed.push(id),
            link: async (id: string) => void linked.push(id),
            unlink: async () => undefined,
          },
        },
        { provide: Session, useValue: { user: signal({ id: 'ada' }) } },
      ],
    });
    const fixture = TestBed.createComponent(AccountVehicleControls);
    fixture.componentRef.setInput('vehicle', { id: 'v', name: 'Wagon' });
    document.body.append(fixture.nativeElement);
    return fixture;
  }

  beforeEach(() => {
    state = { state: 'none', message: '' };
    dismissed.length = 0;
    linked.length = 0;
  });
  afterEach(() => document.body.replaceChildren());

  it('offers to save an unlinked vehicle and says so in a live region', async () => {
    const fixture = render();
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const live = host.querySelector('[aria-live="polite"]')!;
    expect(live).toBeTruthy();
    expect(live.textContent).toContain('Both versions are kept.');

    host.querySelector<HTMLButtonElement>('button[aria-label="Save to account: Wagon"]')!.click();
    await fixture.whenStable();
    expect(linked).toEqual(['v']);
    expect(live.textContent).toContain('Wagon is now linked to your account.');
  });

  it('dismisses a notice with a named button, and shows a linked vehicle’s state', async () => {
    state = { state: 'saved', message: 'Saved to your account.' };
    const fixture = render();
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.textContent).toContain('Saved to your account.');
    expect(host.querySelector('button[aria-label="Unlink Wagon from the account"]')).toBeTruthy();
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Dismiss: Both versions are kept."]')!
      .click();
    expect(dismissed).toEqual(['n1']);
  });
});
