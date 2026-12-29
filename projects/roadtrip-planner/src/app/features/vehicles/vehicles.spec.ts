import { signal, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Session } from '../account/session';
import { ROUTING_PROVIDER } from '../../providers/routing.provider';
import { DENVER, MOAB, VEGAS, setUp } from '../route-builder/test-setup.spec-helper';
import { TripStore } from '../trips/trip-store';
import { AccountVehicles } from './account-vehicles';
import { VehiclePanel } from './vehicle-panel';
import { VEHICLES_KEY, VehicleStore } from './vehicle-store';

describe('vehicles', () => {
  async function render(before?: () => void, ...providers: Provider[]) {
    const context = await setUp(...providers);
    before?.();
    const fixture = TestBed.createComponent(VehiclePanel);
    const host: HTMLElement = fixture.nativeElement;
    document.body.append(host);
    const text = () => host.textContent!.replace(/\s+/g, ' ');
    const press = async (name: string) => {
      const button = [...host.querySelectorAll('button')].find(
        (element) => (element.getAttribute('aria-label') ?? element.textContent!.trim()) === name,
      )!;
      button.click();
      await fixture.whenStable();
    };
    const type = async (label: string, value: string) => {
      const id = [...host.querySelectorAll('label')].find(
        (element) => element.textContent!.trim() === label,
      )!.htmlFor;
      const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    const add = async (name: string, mpg: string, tank: string) => {
      await press('Add vehicle');
      await type('Vehicle name', name);
      await type('Vehicle fuel economy (mpg)', mpg);
      await type('Tank size (US gallons)', tank);
      await press('Save vehicle');
    };
    await fixture.whenStable();
    return { ...context, fixture, host, text, press, type, add };
  }

  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it('saves several vehicles, remembers them and applies the chosen mpg to costs', async () => {
    const { store, host, text, add, press, fixture } = await render();
    await add('Wagon', '30', '12');
    expect(store.trip()!.settings.mpg).toBe(30);
    await add('Van', '18', '25');
    expect(store.trip()!.settings.mpg).toBe(18);
    expect(text()).toContain('Range: about 450 mi');

    const select = host.querySelector('select')!;
    select.value = [...select.options].find((o) => o.label === 'Wagon')!.value;
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(store.trip()!.settings.mpg).toBe(30);

    const saved = JSON.parse(localStorage.getItem(VEHICLES_KEY)!);
    expect(saved.vehicles.map((v: { name: string }) => v.name)).toEqual(['Wagon', 'Van']);

    store.updateSettings({ mpg: 25 });
    await fixture.whenStable();
    expect(text()).toContain('Costs for this trip use 25 mpg');
    await press('Use 30 mpg for costs');
    expect(store.trip()!.settings.mpg).toBe(30);

    await press('Delete Wagon');
    expect(TestBed.inject(VehicleStore).selected()).toBeNull();
    expect(text()).toContain('Choose a vehicle');
    expect(document.activeElement!.textContent!.trim()).toBe('Add vehicle');
  });

  it('leaves a shared trip’s mpg alone until asked to change it', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    const { store, host, text, add, press, fixture } = await render(() => {
      const link = { server: 'https://share.example', room: 'r'.repeat(22), key: 'k'.repeat(43) };
      const id = TestBed.inject(TripStore).trip()!.id;
      localStorage.setItem('roadtrip:rooms', JSON.stringify({ [id]: link }));
    });

    await add('Wagon', '30', '12');
    await add('Van', '18', '25');
    expect(store.trip()!.settings.mpg).toBe(25);

    const select = host.querySelector('select')!;
    select.value = [...select.options].find((o) => o.label === 'Wagon')!.value;
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(store.trip()!.settings.mpg).toBe(25);
    expect(text()).toContain('changes the estimate for everyone editing');

    await press('Use 30 mpg for costs');
    expect(store.trip()!.settings.mpg).toBe(30);
    expect(text()).not.toContain('everyone editing');
  });

  it('rejects a vehicle with missing or impossible values', async () => {
    const { host, text, add } = await render();
    await add(' ', '0', '');
    expect(text()).toContain('Enter a name.');
    expect(text()).toContain('Enter a number from 1 to 1000.');
    expect(localStorage.getItem(VEHICLES_KEY)).toBeNull();
    expect(host.querySelector('form')).not.toBeNull();
  });

  it('keeps entries it cannot read, and survives unreadable storage', async () => {
    const newer = { id: 'e', kind: 'electric', name: 'EV' };
    const { add } = await render(() =>
      localStorage.setItem(VEHICLES_KEY, JSON.stringify({ vehicles: [newer], selectedId: 'e' })),
    );
    await add('Wagon', '30', '12');
    expect(JSON.parse(localStorage.getItem(VEHICLES_KEY)!).vehicles).toContainEqual(newer);
  });

  it('flags a long leg, suggests a fuel stop and adds it', async () => {
    const { store, text, add, press } = await render();
    store.addStop(DENVER);
    store.addStop(MOAB);
    store.addStop(VEGAS);
    await add('Bike', '50', '4');
    await vi.waitFor(() => expect(text()).toContain('longer than your range'));
    expect(text()).toContain('Fill up about 180 mi from the start, between Denver and Moab.');

    await press('Add stop for fuel at 180 mi');
    const stop = store.trip()!.stops[1];
    expect(stop.refuel).toBe(true);
    await vi.waitFor(() => expect(store.trip()!.stops[1].name).toContain('Fuel stop near'));
    expect(text()).toContain('Fuel stop added.');
  });

  it('fills up at a stop reached nearly empty, without adding another there', async () => {
    const leg = (miles: number) => ({
      distanceMeters: miles * 1609.344,
      durationSeconds: miles * 60,
      geometry: [
        [DENVER.location.lng, DENVER.location.lat],
        [MOAB.location.lng, MOAB.location.lat],
      ],
      hasTolls: false,
    });
    const route = async () => ({ ...leg(380), legs: [leg(280), leg(100)] });
    const { store, host, text, add, press } = await render(undefined, {
      provide: ROUTING_PROVIDER,
      useValue: { route },
    });
    store.addStop(DENVER);
    store.addStop(MOAB);
    store.addStop(VEGAS);
    await add('Wagon', '30', '10');
    await vi.waitFor(() =>
      expect(text()).toContain(
        'Fill up at Moab, about 280 mi from the start, before driving on to Las Vegas.',
      ),
    );

    await press('Fill up here, at Moab');
    expect(store.trip()!.stops.map((stop) => stop.name)).toEqual(['Denver', 'Moab', 'Las Vegas']);
    expect(store.trip()!.stops[1].refuel).toBe(true);
    expect(text()).toContain('You now fill up at Moab. No fuel stop needed.');
    expect(host.querySelector('ol')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('.status'));
  });

  it('counts the range again from a stop where the traveler fills up', async () => {
    const { store, host, text, add, fixture } = await render();
    store.addStop(DENVER);
    store.addStop(MOAB);
    store.addStop(VEGAS);
    await add('Truck', '20', '25');
    await vi.waitFor(() => expect(text()).toContain('fuel stop suggested'));

    const box = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    expect(box.parentElement!.textContent).toContain('Fill up at Moab');
    box.click();
    await fixture.whenStable();
    expect(store.trip()!.stops[1].refuel).toBe(true);
    await vi.waitFor(() => expect(text()).toContain('No fuel stop needed.'));
  });

  it('plans charging for an electric vehicle, with estimated times and a link out', async () => {
    const { store, host, text, press, type, fixture } = await render();
    store.addStop(DENVER);
    store.addStop(MOAB);
    store.addStop(VEGAS);
    store.updateSettings({ mpg: 31 });
    await press('Add vehicle');
    const select = host.querySelector('select')!;
    select.value = 'electric';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    await type('Vehicle name', 'Ioniq');
    await type('Range on a full battery (miles)', '200');
    await type('Usable battery (kWh)', '75');
    await type('Peak charging power (kW)', '150');
    await press('Save vehicle');
    expect(text()).toContain('Tick at least one connector.');
    host.querySelector<HTMLInputElement>('.connectors input')!.click();
    await press('Save vehicle');

    expect(TestBed.inject(VehicleStore).selected()).toMatchObject({
      kind: 'electric',
      rangeMiles: 200,
      connectors: ['ccs'],
    });
    // An electric vehicle has no mpg to give the trip.
    expect(store.trip()!.settings.mpg).toBe(31);
    expect(text()).not.toContain('mpg');
    expect(text()).toContain('Range: about 200 mi on a full battery.');
    await vi.waitFor(() => expect(text()).toContain('charging stop'));
    expect(text()).toMatch(/Charge about .* min to charge to 80% \(estimated\)/);

    const link = host.querySelector<HTMLAnchorElement>('a')!;
    expect(link.href).toContain('https://abetterrouteplanner.com/?destinations=');
    expect(link.rel).toBe('noopener noreferrer');

    const box = host.querySelector<HTMLInputElement>('details input[type=checkbox]')!;
    expect(box.parentElement!.textContent).toContain('Charge at Moab');
    box.click();
    await fixture.whenStable();
    expect(store.trip()!.stops[1].charge).toBe(true);
    expect(store.trip()!.stops[1].refuel).toBeUndefined();
    await vi.waitFor(() =>
      expect(host.querySelector('details p')!.textContent).toContain('estimated'),
    );
  });

  it('keeps filling up and charging apart when the kind of vehicle changes', async () => {
    // 200 mi then 150 mi: too far for a 250 mi range unless refilled at Moab.
    const leg = (miles: number) => ({
      distanceMeters: miles * 1609.344,
      durationSeconds: miles * 60,
      geometry: [
        [DENVER.location.lng, DENVER.location.lat],
        [MOAB.location.lng, MOAB.location.lat],
      ],
      hasTolls: false,
    });
    const route = async () => ({ ...leg(350), legs: [leg(200), leg(150)] });
    const { store, host, text, fixture } = await render(undefined, {
      provide: ROUTING_PROVIDER,
      useValue: { route },
    });
    store.addStop(DENVER);
    store.addStop(MOAB);
    store.addStop(VEGAS);
    const vehicles = TestBed.inject(VehicleStore);
    const car = vehicles.save({ kind: 'fuel', name: 'Car', mpg: 25, tankGallons: 10 });
    const ev = vehicles.save({
      kind: 'electric',
      name: 'EV',
      rangeMiles: 250,
      batteryKwh: 70,
      maxChargeKw: 150,
      connectors: ['ccs'],
    });
    const moab = () => store.trip()!.stops[1];
    const box = () => host.querySelector<HTMLInputElement>('details input[type=checkbox]')!;
    const use = async (id: string, expected: string) => {
      vehicles.select(id);
      await fixture.whenStable();
      await vi.waitFor(() => expect(text()).toContain(expected));
    };

    // A gas stop is no charge.
    store.updateStop(moab().id, { refuel: true });
    await use(car.id, 'No fuel stop needed.');
    await use(ev.id, '1 charging stop suggested.');
    expect(box().checked).toBe(false);

    // A charge is no fill-up.
    store.updateStop(moab().id, { refuel: false });
    box().click();
    await fixture.whenStable();
    expect(moab()).toMatchObject({ charge: true, refuel: false });
    await use(ev.id, 'No charging stop needed.');
    await use(car.id, '1 fuel stop suggested.');
    expect(box().checked).toBe(false);
  });

  it('counts a browser that had vehicles and none selected as having chosen none', async () => {
    await render(() =>
      localStorage.setItem(
        VEHICLES_KEY,
        JSON.stringify({
          vehicles: [{ id: 'a', kind: 'fuel', name: 'Wagon', mpg: 30, tankGallons: 12 }],
          selectedId: null,
        }),
      ),
    );
    const garage = TestBed.inject(VehicleStore);
    expect(garage.selectDefault('a')).toBe(false);
    expect(garage.selected()).toBeNull();
  });

  it('asks before deleting a vehicle linked to an account, starting on Cancel', async () => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    const removed: string[] = [];
    const account = {
      available: true,
      notices: signal([]),
      status: () => ({ state: 'saved', message: 'Saved to your account.' }),
      linkOwner: () => 'you',
    };
    const { host, press, fixture, add } = await render(
      undefined,
      { provide: AccountVehicles, useValue: account },
      { provide: Session, useValue: { user: signal({ id: 'ada' }) } },
    );
    await add('Wagon', '30', '12');
    const store = TestBed.inject(VehicleStore);
    const remove = store.remove.bind(store);
    store.remove = (id: string) => {
      removed.push(id);
      remove(id);
    };
    await press('Delete Wagon');
    const dialog = host.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('also removes it from your account');
    expect(removed).toEqual([]);
    expect(document.activeElement?.textContent?.trim()).toBe('Cancel');

    await press('Delete vehicle');
    await fixture.whenStable();
    expect(removed).toHaveLength(1);
    expect(store.vehicles()).toEqual([]);
  });
});
