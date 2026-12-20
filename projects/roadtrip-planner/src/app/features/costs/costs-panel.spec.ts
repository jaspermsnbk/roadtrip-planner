import { TestBed } from '@angular/core/testing';
import { FakeFuelPriceProvider, FakeTollProvider } from '@roadtrip/core/testing';
import { FUEL_PRICE_PROVIDER } from '../../providers/fuel-price.provider';
import { TOLL_PROVIDER } from '../../providers/toll.provider';
import { DENVER, MOAB, setUp } from '../route-builder/test-setup.spec-helper';
import { CostsPanel } from './costs-panel';

describe('CostsPanel', () => {
  async function render() {
    const context = await setUp(
      { provide: FUEL_PRICE_PROVIDER, useValue: new FakeFuelPriceProvider(4) },
      { provide: TOLL_PROVIDER, useValue: new FakeTollProvider(10) },
    );
    const fixture = TestBed.createComponent(CostsPanel);
    const host: HTMLElement = fixture.nativeElement;
    const text = () => host.textContent!.replace(/\s+/g, ' ');
    const type = async (label: string, value: string) => {
      const id = [...host.querySelectorAll('label')].find(
        (element) => element.textContent!.trim() === label,
      )!.htmlFor;
      const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      return input;
    };
    const press = async (name: string) => {
      const button = [...host.querySelectorAll('button')].find(
        (element) => (element.getAttribute('aria-label') ?? element.textContent!.trim()) === name,
      )!;
      button.click();
      await fixture.whenStable();
    };
    await fixture.whenStable();
    return { ...context, fixture, host, text, type, press };
  }

  it('estimates fuel by leg, labeled as estimated, and applies the settings', async () => {
    const { store, text, type } = await render();
    store.addStop(DENVER);
    store.addStop(MOAB);
    await vi.waitFor(() => expect(text()).toContain('Leg 1: Denver to Moab'));
    expect(text()).toContain('Fuel (estimated)');
    expect(text()).toContain('Fuel, estimated: $4.00 per gallon, Fake test data');

    await type('Travelers splitting the cost', '2');
    await type('Your fuel price per gallon (optional)', '5');
    expect(store.trip()!.settings).toMatchObject({ travelers: 2, fuelPricePerGallon: 5 });
    await vi.waitFor(() => expect(text()).toContain('your price, $5.00'));
    expect(text()).toContain('Each of 2 travelers');

    await type('Your fuel price per gallon (optional)', '');
    expect(store.trip()!.settings.fuelPricePerGallon).toBeNull();
  });

  it('rejects settings the trip cannot hold', async () => {
    const { store, text, type } = await render();
    await type('Fuel economy (miles per US gallon)', '0');
    await type('Travelers splitting the cost', '1.5');
    expect(text()).toContain('Enter a number above 0');
    expect(text()).toContain('Enter a whole number');
    expect(store.trip()!.settings).toMatchObject({ mpg: 25, travelers: 1 });
  });

  it('adds, edits and removes costs entered by hand', async () => {
    const { store, text, type, press } = await render();
    store.addStop(DENVER);
    await vi.waitFor(() => expect(text()).toContain('At stop'));

    await press('Add cost');
    expect(text()).toContain('Enter an amount of 0 or more.');

    await type('Amount', '120');
    await type('Description (optional)', 'Motel');
    await press('Add cost');
    expect(store.trip()!.stops[0].costs).toMatchObject([
      { category: 'lodging', amount: 120, label: 'Motel' },
    ]);
    expect(text()).toContain('Lodging$120.00');

    await press('Edit Lodging $120.00, Denver, Motel');
    await type('Amount', '90');
    await type('Description (optional)', '');
    await press('Save cost');
    expect(store.trip()!.stops[0].costs).toMatchObject([{ amount: 90 }]);
    expect(store.trip()!.stops[0].costs[0].label).toBeUndefined();

    await press('Remove Lodging $90.00, Denver');
    expect(store.trip()!.stops[0].costs).toEqual([]);
  });
});
