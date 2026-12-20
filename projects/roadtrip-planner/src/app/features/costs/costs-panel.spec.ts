import type { Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PerMileTollProvider, ProviderError, RegionalFuelPriceProvider } from '@roadtrip/core';
import { FakeFuelPriceProvider, FakeTollProvider } from '@roadtrip/core/testing';
import { FUEL_PRICE_PROVIDER } from '../../providers/fuel-price.provider';
import { ROUTING_PROVIDER } from '../../providers/routing.provider';
import { TOLL_PROVIDER } from '../../providers/toll.provider';
import { DENVER, MOAB, VEGAS, setUp } from '../route-builder/test-setup.spec-helper';
import { VehicleStore } from '../vehicles/vehicle-store';
import { CostsPanel } from './costs-panel';

describe('CostsPanel', () => {
  async function render(...providers: Provider[]) {
    const context = await setUp(
      { provide: FUEL_PRICE_PROVIDER, useValue: new FakeFuelPriceProvider(4) },
      { provide: TOLL_PROVIDER, useValue: new FakeTollProvider(10) },
      ...providers,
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

  it('estimates fuel by day, labeled as estimated, and applies the settings', async () => {
    const { store, text, type } = await render();
    store.addStop(DENVER);
    store.addStop(MOAB);
    await vi.waitFor(() => expect(text()).toContain('By day'));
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

  it('does not price fuel for an electric vehicle', async () => {
    const { store, host, text, fixture } = await render();
    store.addStop(DENVER);
    store.addStop(MOAB);
    await vi.waitFor(() => expect(text()).toContain('Fuel (estimated)'));
    // Before there is a route again, only tolls are being waited for.
    store.addStop(VEGAS);
    TestBed.inject(VehicleStore).save({
      kind: 'electric',
      name: 'EV',
      rangeMiles: 250,
      batteryKwh: 70,
      maxChargeKw: 150,
      connectors: ['nacs'],
    });
    await fixture.whenStable();
    expect(text()).not.toContain('fuel and tolls');
    await vi.waitFor(() => expect(text()).toContain('charging not estimated'));
    expect(text()).toContain('ChargingNot estimated');
    expect(text()).toContain('Total without charging');
    expect(text()).toContain('charging not estimated');
    expect(text()).not.toContain('Fuel');
    expect(host.textContent).not.toContain('miles per US gallon');
  });

  /** A routing service whose one leg is wholly tolled, of the given length. */
  const tolledRouting = (miles: number, tollLengthKnown = true): Provider => {
    const distanceMeters = miles * 1609.344;
    const leg = {
      distanceMeters,
      durationSeconds: 3600,
      geometry: [[DENVER.location.lng, DENVER.location.lat] as const],
      hasTolls: true,
      ...(tollLengthKnown ? { tollDistanceMeters: distanceMeters } : {}),
    };
    const route = async () => ({ ...leg, legs: [leg] });
    return { provide: ROUTING_PROVIDER, useValue: { route } };
  };

  it('never shows a negative zero for the stop costs of a leg', async () => {
    // A length for which total - fuel - tolls is a tiny negative number.
    const fuel = (miles: number) => ((miles * 1609.344) / 1609.344 / 25) * 3.098;
    const tolls = (miles: number) => ((miles * 1609.344) / 1609.344) * 0.106;
    const miles = Array.from({ length: 581 }, (_, i) => i + 20).find(
      (m) => fuel(m) + tolls(m) - fuel(m) - tolls(m) < 0,
    )!;
    expect(miles).toBeDefined();
    const { store, text } = await render(
      tolledRouting(miles),
      { provide: FUEL_PRICE_PROVIDER, useValue: new RegionalFuelPriceProvider() },
      { provide: TOLL_PROVIDER, useValue: new PerMileTollProvider() },
    );
    store.addStop(DENVER);
    store.addStop(MOAB);
    await vi.waitFor(() => expect(text()).toContain('stops $0.00'));
    expect(text()).not.toContain('-$');
    expect(text()).toContain('Each leg is priced where it starts');
    expect(text()).toContain('bridge and tunnel tolls can be badly underestimated');
  });

  it('gives both reasons when neither fuel nor tolls can be estimated', async () => {
    const getPrice = () => Promise.reject(new ProviderError('unavailable', 'down'));
    const { store, text } = await render(
      tolledRouting(100, false),
      { provide: FUEL_PRICE_PROVIDER, useValue: { getPrice } },
      { provide: TOLL_PROVIDER, useValue: new PerMileTollProvider() },
    );
    store.addStop(DENVER);
    store.addStop(MOAB);
    await vi.waitFor(() => expect(text()).toContain('tolls whose length is unknown'));
    expect(text()).toContain('No fuel price is available');
  });

  it('keeps the focus in the form when an edit is cancelled', async () => {
    const { store, host, fixture, press } = await render();
    document.body.append(host);
    store.addStop({ ...DENVER, costs: [{ id: 'a', category: 'food', amount: 5 }] });
    await fixture.whenStable();
    await press('Edit Food $5.00, Denver');
    await press('Cancel');
    expect((document.activeElement as HTMLInputElement).type).toBe('number');
    host.remove();
  });

  it('rejects settings the trip cannot hold', async () => {
    const { store, text, type } = await render();
    await type('Fuel economy (miles per US gallon)', '0');
    await type('Travelers splitting the cost', '1.5');
    expect(text()).toContain('Enter a number above 0');
    expect(text()).toContain('Enter a whole number');
    expect(store.trip()!.settings).toMatchObject({ mpg: 25, travelers: 1 });
  });

  it('breaks costs down by the scheduled days, counting each night once', async () => {
    const { store, host, text } = await render();
    store.addStop(DENVER);
    store.addStop({
      ...MOAB,
      overnight: true,
      costs: [{ id: 'a', category: 'lodging', amount: 120 }],
    });
    store.addStop(VEGAS);
    store.updateSettings({ maxDriveMinutesPerDay: 300 });
    const days = () => [...host.querySelectorAll('ol li')].map((li) => li.textContent!);
    // Moab is slept at; the drive on to Las Vegas takes more than a day, so is split again.
    await vi.waitFor(() => expect(days()).toHaveLength(3));
    expect(days()[0]).toContain('Day 1');
    expect(days()[0]).toContain('stops $120.00');
    expect(days()[1]).toContain('stops $0.00');
    expect(days()[2]).toContain('stops $0.00');
    expect(text()).toContain('Lodging$120.00');
    expect(text()).not.toContain('not available yet');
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
