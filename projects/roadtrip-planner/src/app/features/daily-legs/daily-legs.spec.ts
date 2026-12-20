import { TestBed } from '@angular/core/testing';
import { DENVER, MOAB, VEGAS, setUp } from '../route-builder/test-setup.spec-helper';
import { RouteState } from '../route-builder/route-state';
import { DailyLegsPanel } from './daily-legs-panel';
import { formatClock, formatDate } from './format';
import { NIGHT_STEP_SECONDS, ScheduleState } from './schedule-state';

/** Denver to Moab to Las Vegas, about 10 hours at the fake speed, 3 hours a day. */
async function start(minutes = 180) {
  const context = await setUp();
  const { store } = context;
  store.addStop(DENVER);
  store.addStop(MOAB);
  store.addStop(VEGAS);
  store.updateSettings({ maxDriveMinutesPerDay: minutes });
  const state = TestBed.inject(ScheduleState);
  const route = TestBed.inject(RouteState);
  const settled = () =>
    vi.waitFor(() => {
      expect(route.status()).toBe('ready');
      expect(state.stale()).toBe(false);
    });
  await settled();
  const days = () => state.schedule()!.days;
  const stops = () => store.trip()!.stops;
  return { ...context, state, settled, days, stops };
}

describe('ScheduleState', () => {
  it('splits the open trip into days and follows the settings', async () => {
    const { store, days, state } = await start();
    expect(days()).toHaveLength(4);
    store.updateSettings({ maxDriveMinutesPerDay: 600 });
    expect(days().length).toBeLessThan(3);
    expect(state.byStop().get(store.trip()!.stops[0].id)!.visits).toHaveLength(1);
  });

  it('keeps the last days, marked stale, while a new route loads', async () => {
    const { store, state, settled } = await start();
    const before = state.schedule();
    store.addStop(DENVER);
    expect(state.stale()).toBe(true);
    expect(state.schedule()).toBe(before);
    await settled();
    expect(state.schedule()).not.toBe(before);
  });

  it('keeps a suggested night as a named overnight stop', async () => {
    const { state, stops, settled, days } = await start();
    state.keep(1);
    await vi.waitFor(() => expect(stops()[1].name).toMatch(/^Overnight near /));
    expect(stops()).toHaveLength(4);
    expect(stops()[1].overnight).toBe(true);
    await settled();
    expect(days()[0].night).toMatchObject({ chosen: true, stopId: stops()[1].id });
    expect(state.announcement()).toContain('day 1');
  });

  it('moves a night later and earlier, reusing the overnight stop it made', async () => {
    const { state, stops, settled, days } = await start();
    const first = days()[0].night!.routeDriveSeconds;

    state.shift(1, 1);
    await settled();
    expect(stops()).toHaveLength(4);
    expect(days()[0].night!.routeDriveSeconds).toBeCloseTo(first + NIGHT_STEP_SECONDS, -2);
    expect(days()[0].overLimitSeconds).toBeGreaterThan(0);
    const id = stops()[1].id;

    state.shift(1, -1);
    await settled();
    state.shift(1, -1);
    await settled();
    expect(stops().map((stop) => stop.id)[1]).toBe(id);
    expect(stops()).toHaveLength(4);
    expect(days()[0].driveSeconds).toBeCloseTo(180 * 60 - NIGHT_STEP_SECONDS, -2);
    // Later days start from the new night.
    expect(days()[1].startDriveSeconds).toBeCloseTo(days()[0].driveSeconds);
  });

  it('stops at the farthest a night may be moved', async () => {
    const { state, settled, days } = await start();
    for (let i = 0; i < 4; i++) {
      state.shift(1, 1);
      await settled();
    }
    expect(state.canMoveLater(days()[0])).toBe(false);
    const drive = days()[0].driveSeconds;
    state.shift(1, 1);
    await settled();
    expect(days()[0].driveSeconds).toBe(drive);
  });

  it('leaves a real place on the route when its night moves', async () => {
    const { store, state, stops, settled, days } = await start(300);
    const moab = stops()[1];
    store.updateStop(moab.id, { overnight: true });
    state.shift(1, 1);
    await settled();
    expect(stops().map((stop) => stop.name)[1]).toBe('Moab');
    expect(stops()[1]).toMatchObject({ overnight: false, location: moab.location });
    expect(stops()[2].overnight).toBe(true);
    expect(days()[0].night!.stopId).toBe(stops()[2].id);
  });

  it('carries its own overnight stop past a real one', async () => {
    const { state, stops, settled, days } = await start();
    state.keep(1);
    await settled();
    const id = stops()[1].id;
    expect(state.drop(1, { lng: -110, lat: 38 })).toBe(true);
    await settled();
    expect(stops()).toHaveLength(4);
    expect(stops()[1].name).toBe('Moab');
    expect(stops()[2].id).toBe(id);
    expect(days()[0].visits.map((visit) => visit.stopIndex)).toEqual([0]);
  });

  it('places a dragged night in route order and recomputes', async () => {
    const { state, stops, settled, days } = await start();
    // Just beyond Moab, on the way to Las Vegas.
    expect(state.drop(1, { lng: -110 + 360, lat: 38 })).toBe(true);
    await settled();
    // Too far for the grace, so day 1 now has a suggestion before it.
    expect(stops().map((stop) => stop.name.split(' ')[0])).toEqual([
      'Denver',
      'Moab',
      'Overnight',
      'Las',
    ]);
    expect(stops()[2].location.lng).toBeCloseTo(-110);
    expect(days()[0].night!.stopId).toBeNull();
    expect(state.drop(99, { lng: 0, lat: 0 })).toBe(false);
  });
});

describe('DailyLegsPanel', () => {
  async function render() {
    const context = await start(300);
    const fixture = TestBed.createComponent(DailyLegsPanel);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const enter = async (selector: string, value: string) => {
      const field = element.querySelector<HTMLInputElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    return { ...context, fixture, element, enter };
  }

  it('shows distance, drive time and arrival for each day', async () => {
    const { element, days } = await render();
    const items = element.querySelectorAll('[data-day]');
    expect(items).toHaveLength(days().length);
    expect(items[0].textContent).toMatch(/mi, 5 h driving/);
    expect(items[0].textContent).toContain('Leave 9:00 AM, arrive 2:00 PM');
    expect(items[0].textContent).toContain('Suggested overnight between Moab and Las Vegas');
  });

  it('saves valid settings and rejects others', async () => {
    const { element, enter, store } = await render();
    await enter('input[type="number"]', '7.5');
    expect(store.trip()!.settings.maxDriveMinutesPerDay).toBe(450);
    await enter('input[type="time"]', '07:30');
    expect(store.trip()!.settings.dayStartTime).toBe('07:30');
    await enter('input[type="number"]', '0');
    expect(element.textContent).toContain('Enter 1 to 24 hours.');
    await enter('input[type="time"]', '');
    expect(element.textContent).toContain('Enter a time.');
    expect(store.trip()!.settings).toMatchObject({
      maxDriveMinutesPerDay: 450,
      dayStartTime: '07:30',
    });
  });
});

describe('schedule formats', () => {
  it('writes times of day and dates', () => {
    expect(formatClock(0, 0)).toBe('12:00 AM');
    expect(formatClock(12 * 60 + 5, 0)).toBe('12:05 PM');
    expect(formatClock(1440 + 90, 0)).toBe('1:30 AM (+1 day)');
    expect(formatClock(3 * 1440 + 540, 1)).toBe('9:00 AM (+2 days)');
    expect(formatDate('2026-05-01')).toBe('Fri, May 1');
  });
});
