import { TestBed } from '@angular/core/testing';
import { RoutePanel } from './route-panel';
import { DENVER, MOAB, VEGAS, setUp } from './test-setup.spec-helper';

async function start() {
  const context = await setUp();
  const fixture = TestBed.createComponent(RoutePanel);
  // In the document, so that focus works.
  document.body.append(fixture.nativeElement);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const rows = () => [...element.querySelectorAll('li[data-stop]')];
  const names = () => rows().map((row) => row.querySelector('.select')!.textContent!.trim());
  const button = (label: string) =>
    element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  return { ...context, fixture, element, rows, names, button };
}

describe('RoutePanel', () => {
  afterEach(() => document.body.replaceChildren());

  it('adds a stop found by name', async () => {
    const { element, fixture, store, names } = await start();
    const input = element.querySelector<HTMLInputElement>('[role="combobox"]')!;
    input.value = 'moab';
    input.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(element.querySelectorAll('[role="option"]')).toHaveLength(1));
    element.querySelector<HTMLElement>('[role="option"]')!.click();
    await fixture.whenStable();
    expect(names()).toEqual(['1. Moab']);
    expect(store.trip()!.stops[0].location).toEqual(MOAB.location);
    expect(input.value).toBe('');
  });

  it('reorders and removes stops from the keyboard, keeping focus', async () => {
    const { fixture, element, store, names, button } = await start();
    for (const stop of [DENVER, MOAB, VEGAS]) store.addStop(stop);
    await fixture.whenStable();

    const down = button('Move Denver down');
    down.focus();
    down.click();
    await fixture.whenStable();
    expect(names()).toEqual(['1. Moab', '2. Denver', '3. Las Vegas']);
    expect(document.activeElement).toBe(button('Move Denver down'));
    expect(element.textContent).toContain('Moved Denver to position 2 of 3.');
    expect(button('Move Moab up').getAttribute('aria-disabled')).toBe('true');
    button('Move Moab up').click();
    expect(store.trip()!.stops[0].name).toBe('Moab');

    button('Remove Denver').click();
    await fixture.whenStable();
    expect(names()).toEqual(['1. Moab', '2. Las Vegas']);
    expect(document.activeElement?.textContent).toContain('Las Vegas');

    button('Remove Las Vegas').click();
    button('Remove Moab').click();
    await fixture.whenStable();
    expect(document.activeElement?.getAttribute('role')).toBe('combobox');
  });

  it('shows legs and totals, and loops the trip', async () => {
    const { fixture, element, store, rows } = await start();
    store.addStop(DENVER);
    store.addStop(MOAB);
    await vi.waitFor(() => expect(element.textContent).toContain('Total:'));
    expect(rows()[0].textContent).toContain('Start');
    expect(rows()[0].textContent).toContain('To next stop:');
    expect(rows()[1].textContent).toContain('End');

    element.querySelector<HTMLInputElement>('[role="switch"]')!.click();
    await vi.waitFor(() => expect(element.textContent).toContain('Back to start:'));
    await fixture.whenStable();
    expect(store.trip()!.settings.roundTrip).toBe(true);
    expect(rows()[0].textContent).toContain('Start and end');
  });

  it('has no limit on stops', async () => {
    const { fixture, store, rows } = await start();
    for (let i = 0; i < 60; i++) {
      store.addStop({ name: `Stop ${i}`, location: { lng: -100 + i / 10, lat: 40 } });
    }
    await fixture.whenStable();
    expect(rows()).toHaveLength(60);
  });
});
