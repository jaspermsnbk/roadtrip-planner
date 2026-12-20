import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { createStop, createTrip, toGpx, toKml } from '@roadtrip/core';
import { DENVER, MOAB, VEGAS, setUp } from '../route-builder/test-setup.spec-helper';
import { HandoffPanel } from './handoff-panel';
import PrintPage from './print-page';

const links = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')].map((a) =>
    a.textContent!.trim(),
  );

describe('export files', () => {
  it.each([
    ['GPX', toGpx],
    ['KML', toKml],
  ])('%s parses as XML and gives hostile text back unchanged', (_, build) => {
    const name = `<script>&amp; "x" 'y' ]]> 🚗`;
    const location = { lng: 1, lat: 2 };
    const trip = createTrip({
      now: '2026-01-01T00:00:00Z',
      name,
      stops: [
        createStop({ name, location, links: [{ id: 'l', url: 'https://a.test/?"<&' }] }),
        createStop({ name: 'b\u0001c', location }),
      ],
    });

    const xml = new DOMParser().parseFromString(
      build(trip, { geometry: [[1, 2]] }),
      'application/xml',
    );

    expect(xml.getElementsByTagName('parsererror')).toHaveLength(0);
    const names = [...xml.getElementsByTagName('name')].map((node) => node.textContent);
    expect(names).toContain(name);
    expect(names).toContain('bc');
    expect(xml.getElementsByTagName('script')).toHaveLength(0);
  });
});

describe('HandoffPanel', () => {
  async function render() {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const { store } = await setUp();
    const fixture = TestBed.createComponent(HandoffPanel);
    const element: HTMLElement = fixture.nativeElement;
    await fixture.whenStable();
    return { store, fixture, element };
  }

  it('asks for stops before offering directions or files', async () => {
    const { element } = await render();

    expect(element.textContent).toContain('Add at least two stops');
    expect(links(element)).toEqual([]);
    expect(element.textContent).not.toContain('Download GPX');
  });

  it('drops the download status once the trip changes', async () => {
    URL.createObjectURL ??= () => '';
    URL.revokeObjectURL ??= () => undefined;
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { store, fixture, element } = await render();
    store.addStop(DENVER);
    await fixture.whenStable();
    [...element.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Download GPX'))!
      .click();
    await fixture.whenStable();
    const status = element.querySelector('[role="status"]')!;
    expect(status.textContent).toContain('Downloaded untitled-trip.gpx');

    store.rename('Utah');
    await fixture.whenStable();
    expect(status.textContent).toBe('');
    vi.restoreAllMocks();
  });

  it('links each day in both apps, split at overnight stops', async () => {
    const { store, fixture, element } = await render();
    store.addStop(DENVER);
    store.addStop({ ...MOAB, overnight: true });
    store.addStop(VEGAS);
    // Long enough that only the chosen night splits the trip.
    store.updateSettings({ maxDriveMinutesPerDay: 600 });
    await fixture.whenStable();

    expect(links(element).map((text) => text.replace(/\s+/g, ' '))).toEqual(
      ['Google Maps', 'Apple Maps'].flatMap((app) => [
        `Day 1: Denver to Moab in ${app} (opens in a new tab)`,
        `Day 2: Moab to Las Vegas in ${app} (opens in a new tab)`,
      ]),
    );
    expect(element.querySelector('a[href="/print"]')).not.toBeNull();
  });

  it('ends days where the schedule does, at suggested overnights and long visits', async () => {
    const { store, fixture, element } = await render();
    store.addStop(DENVER);
    store.addStop({ ...MOAB, visitMinutes: 1440 });
    store.addStop(VEGAS);
    store.updateSettings({ maxDriveMinutesPerDay: 300 });
    const google = () =>
      links(element)
        .filter((text) => text.includes('Google'))
        .map((text) => text.replace(/ in Google.*/s, ''));

    await vi.waitFor(() =>
      expect(google()).toEqual([
        'Day 1: Denver to Moab',
        'Day 2: Moab to Suggested overnight 2',
        'Day 3: Suggested overnight 2 to Las Vegas',
      ]),
    );
    await fixture.whenStable();
  });

  it('splits Google links further when shorter links are chosen', async () => {
    const { store, fixture, element } = await render();
    for (let i = 0; i < 6; i++) store.addStop(DENVER);
    await fixture.whenStable();
    const google = () =>
      element.querySelectorAll('a[href^="https://www.google.com/maps/dir/"]').length;
    expect(google()).toBe(1);

    element.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
    await fixture.whenStable();

    expect(google()).toBe(2);
  });
});

describe('PrintPage', () => {
  it('shows the days, including suggested overnights', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const { store } = await setUp();
    store.addStop(DENVER);
    store.addStop(MOAB);
    store.updateSettings({ maxDriveMinutesPerDay: 180 });
    const fixture = TestBed.createComponent(PrintPage);
    const element: HTMLElement = fixture.nativeElement;

    await vi.waitFor(() => expect(element.querySelectorAll('ul li')).toHaveLength(2), {
      timeout: 3000,
    });
    const [first, second] = [...element.querySelectorAll('ul li')].map((li) => li.textContent!);
    expect(first).toContain('3 h driving, leave 9:00 AM, arrive 12:00 PM, suggested overnight at');
    expect(second).toContain('end of the trip');
    expect(element.querySelector('ol > li')!.textContent).toContain('End of day 1 on the way');
  });

  it('lists every stop with its details and drives', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const { store } = await setUp();
    store.addStop({ ...DENVER, note: 'Fill up', visitMinutes: 90 });
    store.addStop({ ...MOAB, overnight: true });
    store.addCost(store.trip()!.stops[1].id, { category: 'lodging', amount: 120 });
    store.updateSettings({ roundTrip: true });
    const fixture = TestBed.createComponent(PrintPage);
    const element: HTMLElement = fixture.nativeElement;

    await vi.waitFor(() => expect(element.textContent).toContain('Total drive:'), {
      timeout: 3000,
    });

    const items = [...element.querySelectorAll('ol > li')].map((li) => li.textContent!);
    expect(items).toHaveLength(2);
    expect(items[0]).toContain('Fill up');
    expect(items[0]).toContain('Time here: 1 h 30 min');
    expect(items[0]).toContain('Drive to Moab:');
    expect(items[1]).toContain('Overnight stay');
    expect(items[1]).toContain('lodging: $120.00');
    expect(items[1]).toContain('Drive to Denver:');
  });
});
