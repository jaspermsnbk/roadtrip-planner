import { TestBed } from '@angular/core/testing';
import { TRIP_LIMITS } from '@roadtrip/core';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { provideTheme } from '../../theme/theme';
import { RenameTripDialog } from './rename-trip-dialog';
import { TripStore } from './trip-store';
import { TripSwitcher } from './trip-switcher';

describe('Renaming from the planner', () => {
  // jsdom has no modal dialogs; the real behavior is covered by e2e/trips.spec.ts.
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    localStorage.clear();
  });

  async function setup() {
    TestBed.configureTestingModule({ providers: [provideTheme()] });
    const store = TestBed.inject(TripStore);
    await store.ready;
    const fixture = TestBed.createComponent(TripSwitcher);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const rename = () => element.querySelector<HTMLButtonElement>('button[aria-label^="Rename"]')!;
    const input = () => element.querySelector<HTMLInputElement>('dialog input')!;
    const type = async (value: string) => {
      input().value = value;
      input().dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    const submit = async () => {
      element
        .querySelector('dialog form')!
        .dispatchEvent(new Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(element.querySelector('dialog')!.open).toBe(false));
      await fixture.whenStable();
    };
    return { store, fixture, element, rename, input, type, submit };
  }

  it('renames the open trip with a trimmed name and announces it', async () => {
    const { store, element, rename, input, type, submit } = await setup();
    expect(rename().getAttribute('aria-label')).toBe('Rename Untitled trip');

    rename().click();
    await vi.waitFor(() => expect(input()).toBeTruthy());
    await vi.waitFor(() => expect(input().value).toBe('Untitled trip'));
    await type('  Utah parks  ');
    await submit();

    await vi.waitFor(() => expect(store.trip()?.name).toBe('Utah parks'));
    expect(store.trips().map((t) => t.name)).toEqual(['Utah parks']);
    await vi.waitFor(() =>
      expect(element.querySelector('[role="status"]')?.textContent).toBe('Renamed to Utah parks.'),
    );
    expect(element.querySelector('option:checked')?.textContent?.trim()).toBe('Utah parks');
  });

  it('does not save an empty name and limits the length', async () => {
    const { store, element, rename, input, type, fixture } = await setup();
    rename().click();
    await vi.waitFor(() => expect(input()).toBeTruthy());
    expect(input().getAttribute('maxlength')).toBe(String(TRIP_LIMITS.name));

    await type('   ');
    expect(element.querySelector('dialog [role="alert"]')?.textContent).toContain('Enter a name');
    const save = element.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!;
    expect(save.disabled).toBe(true);
    element.querySelector('dialog form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(store.trip()?.name).toBe('Untitled trip');
    expect(element.querySelector('dialog')!.open).toBe(true);
  });

  it('keeps the name and says so when the rename cannot be saved', async () => {
    const { store, element, rename, type, submit, input } = await setup();
    vi.spyOn(store, 'renameTrip').mockRejectedValue(new Error('boom'));
    rename().click();
    await vi.waitFor(() => expect(input()).toBeTruthy());
    await type('Utah');
    await submit();
    await vi.waitFor(() =>
      expect(element.querySelector('[role="alert"]')?.textContent).toContain(
        'Something went wrong',
      ),
    );
    expect(store.trip()?.name).toBe('Untitled trip');
  });

  it('opens with the name of the trip it is opened for, every time', async () => {
    const { store, element, input, fixture } = await setup();
    const first = store.trips()[0].id;
    await store.renameTrip(first, 'Alpha');
    const second = await store.createTrip('Beta');
    await fixture.whenStable();
    const dialog = fixture.debugElement.query((e) => e.name === 'app-rename-trip-dialog')
      .componentInstance as RenameTripDialog;
    const close = async () => {
      element.querySelector('dialog')!.close();
      await fixture.whenStable();
    };

    dialog.open(second, 'Beta');
    await vi.waitFor(() => expect(input().value).toBe('Beta'));
    await close();
    dialog.open(first, 'Alpha');
    await vi.waitFor(() => expect(input().value).toBe('Alpha'));
  });

  it.each([
    ['the trip on screen', true, ['Laptop plan', 'Theirs']],
    ['the version it moved from', false, ['Mine', 'Laptop plan']],
  ])('renames %s after a trip has moved to a new id', async (_, openedBefore, names) => {
    const { store, fixture, input } = await setup();
    const id = store.trip()!.id;
    const dialog = fixture.debugElement.query((e) => e.name === 'app-rename-trip-dialog')
      .componentInstance as RenameTripDialog;
    const fork = () =>
      store.forkTrip({ ...store.trip()!, name: 'Theirs' }, { id: 'copy', name: 'Mine' });
    if (!openedBefore) await fork();
    dialog.open(id, 'Untitled trip');
    await vi.waitFor(() => expect(input().value).toBe('Untitled trip'));
    if (openedBefore) await fork();
    input().value = 'Laptop plan';
    input().dispatchEvent(new Event('input'));
    fixture.nativeElement
      .querySelector('dialog form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));

    await vi.waitFor(async () =>
      expect([(await store.readTrip('copy'))?.name, (await store.readTrip(id))?.name]).toEqual(
        names,
      ),
    );
  });
});
