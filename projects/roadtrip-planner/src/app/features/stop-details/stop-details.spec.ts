import { inputBinding } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { DENVER, setUp } from '../route-builder/test-setup.spec-helper';
import { linkDomain } from './link-domain';
import { StopDetails } from './stop-details';

describe('linkDomain', () => {
  it('names the host of web links only', () => {
    expect(linkDomain('https://www.nps.gov/arch')).toBe('nps.gov');
    expect(linkDomain('HTTP://Example.com:8080/a')).toBe('example.com');
    expect(linkDomain('https://nps.gov@evil.example/')).toBe('evil.example');
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,x',
      'ftp://a.b',
      'nps.gov',
      'http:a',
    ]) {
      expect(linkDomain(url)).toBeNull();
    }
  });
});

describe('StopDetails', () => {
  async function render() {
    const { store } = await setUp();
    const id = store.addStop(DENVER);
    const fixture = TestBed.createComponent(StopDetails, {
      bindings: [inputBinding('stopId', () => id)],
    });
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const stop = () => store.trip()!.stops[0];
    return { store, id, fixture, element, stop };
  }

  async function click(fixture: ComponentFixture<unknown>, name: string) {
    const button = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()).startsWith(name),
    );
    expect(button, name).toBeDefined();
    button!.click();
    await fixture.whenStable();
  }

  function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const inputs = (element: HTMLElement) => [...element.querySelectorAll('input')];
  const leave = (field: Element) => {
    field.dispatchEvent(new Event('blur'));
    field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  };

  it('saves a note when the field is left, not on each keystroke', async () => {
    const { fixture, element, stop } = await render();
    await click(fixture, 'Details');
    const note = element.querySelector('textarea')!;
    type(note, 'Conf');
    type(note, 'Confirmation 123');
    expect(stop().note).toBe('');
    leave(note);
    await fixture.whenStable();
    expect(stop().note).toBe('Confirmation 123');
    expect(element.querySelector('.summary')!.textContent).toContain('Note');
  });

  it('saves after a pause in typing, and when the details close', async () => {
    const { fixture, element, stop } = await render();
    await click(fixture, 'Details');
    type(element.querySelector('textarea')!, 'first');
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(stop().note).toBe('first');
    type(element.querySelector('textarea')!, 'second');
    await click(fixture, 'Details');
    expect(element.querySelector('textarea')).toBeNull();
    expect(stop().note).toBe('second');
  });

  it('shows a change made elsewhere', async () => {
    const { store, id, fixture, element } = await render();
    await click(fixture, 'Details');
    store.updateStop(id, { note: 'From another tab', visitMinutes: 75 });
    await fixture.whenStable();
    expect(element.querySelector('textarea')!.value).toBe('From another tab');
    expect(inputs(element).map((i) => i.value)).toEqual(['1', '15']);
  });

  it('stores the visit duration as whole minutes and rejects negatives', async () => {
    const { fixture, element, stop } = await render();
    await click(fixture, 'Details');
    const [hours, minutes] = inputs(element);
    type(hours, '1.5');
    leave(hours);
    await fixture.whenStable();
    expect(stop().visitMinutes).toBe(90);
    expect([hours.value, minutes.value]).toEqual(['1', '30']);
    expect(element.querySelector('.summary')!.textContent).toContain('Visit 1 h 30 min');

    type(minutes, '-5');
    leave(minutes);
    await fixture.whenStable();
    expect(stop().visitMinutes).toBe(90);
    expect(element.querySelector('[role=alert]')!.textContent).toContain('Enter a duration');
    expect(minutes.getAttribute('aria-invalid')).toBe('true');
    expect(minutes.getAttribute('aria-describedby')).toBe(
      element.querySelector('[role=alert]')!.id,
    );
    expect(hours.getAttribute('aria-invalid')).toBeNull();

    type(hours, '');
    type(minutes, '');
    leave(minutes);
    await fixture.whenStable();
    expect(stop().visitMinutes).toBe(0);
  });

  it('keeps the duration as typed while focus moves between its fields', async () => {
    const { fixture, element, stop } = await render();
    await click(fixture, 'Details');
    const [hours, minutes] = inputs(element);
    type(hours, '1.5');
    hours.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: minutes }));
    await fixture.whenStable();
    expect([hours.value, minutes.value]).toEqual(['1.5', '']);
    type(minutes, '10');
    leave(minutes);
    await fixture.whenStable();
    expect(stop().visitMinutes).toBe(100);
    expect([hours.value, minutes.value]).toEqual(['1', '40']);
  });

  it('redraws the duration even if no render saw the last keystrokes', async () => {
    const { fixture, element, stop } = await render();
    await click(fixture, 'Details');
    const [hours] = inputs(element);
    type(hours, '1');
    await fixture.whenStable();
    type(hours, '1.5');
    leave(hours);
    await fixture.whenStable();
    expect(stop().visitMinutes).toBe(90);
    expect(
      inputs(element)
        .map((i) => i.value)
        .slice(0, 2),
    ).toEqual(['1', '30']);
  });

  it('carries no typing or open form to another trip with the same stop ids', async () => {
    const { store, fixture, element, stop } = await render();
    await click(fixture, 'Details');
    await click(fixture, 'Add a link');
    const copy = await store.exportTrip(store.trip()!.id);
    const original = stop().id;
    type(element.querySelector('textarea')!, 'for the first trip');
    await store.importBackup(copy);
    await fixture.whenStable();
    expect(stop().id).toBe(original);
    expect(element.querySelector('form')).toBeNull();
    expect(element.querySelector('textarea')!.value).toBe('');
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(stop().note).toBe('');
  });

  it('notes what was typed as the page unloads, for the next load', async () => {
    const { fixture, element, store, id, stop } = await render();
    await click(fixture, 'Details');
    type(element.querySelector('textarea')!, 'last words');
    window.dispatchEvent(new Event('beforeunload'));
    // The page is still alive while the store shows the save: the backup must survive that.
    await fixture.whenStable();
    const key = `roadtrip:unsaved:${store.trip()!.id}:${id}`;
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ note: ['', 'last words'] });
    expect(stop().note).toBe('last words');
  });

  it('restores an edit that was lost, but not over a newer value', async () => {
    const { store } = await setUp();
    const id = store.addStop({ ...DENVER, note: 'old', visitMinutes: 30 });
    const key = `roadtrip:unsaved:${store.trip()!.id}:${id}`;
    const since = [store.trip()!.updatedAt];
    localStorage.setItem(
      key,
      JSON.stringify({ since, note: ['old', 'typed'], visitMinutes: [10, 45] }),
    );
    const fixture = TestBed.createComponent(StopDetails, {
      bindings: [inputBinding('stopId', () => id)],
    });
    await fixture.whenStable();
    expect(store.trip()!.stops[0]).toMatchObject({ note: 'typed', visitMinutes: 30 });
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('does not bring back an edit that was saved, then reverted elsewhere', async () => {
    const { fixture, element, store, id, stop } = await render();
    await click(fixture, 'Details');
    type(element.querySelector('textarea')!, 'secret');
    window.dispatchEvent(new Event('beforeunload'));
    // `updatedAt` counts milliseconds.
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.updateStop(id, { note: '' });
    const next = TestBed.createComponent(StopDetails, {
      bindings: [inputBinding('stopId', () => id)],
    });
    await next.whenStable();
    expect(stop().note).toBe('');
    expect(Object.keys(localStorage).filter((key) => key.includes('unsaved'))).toEqual([]);
  });

  it('forgets backups for deleted trips and removed stops', async () => {
    const { store } = await setUp();
    const id = store.addStop(DENVER);
    const gone = ['roadtrip:unsaved:deleted:x', `roadtrip:unsaved:${store.trip()!.id}:removed`];
    for (const key of gone) localStorage.setItem(key, '{}');
    const fixture = TestBed.createComponent(StopDetails, {
      bindings: [inputBinding('stopId', () => id)],
    });
    await fixture.whenStable();
    expect(gone.map((key) => localStorage.getItem(key))).toEqual([null, null]);
  });

  it('adds, edits and removes links, showing each domain', async () => {
    const { fixture, element, stop } = await render();
    await click(fixture, 'Details');
    await click(fixture, 'Add a link');
    const submit = async () => {
      element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await fixture.whenStable();
    };
    const linkInputs = () => inputs(element).slice(2);

    type(linkInputs()[0], 'javascript:alert(1)');
    await submit();
    expect(stop().links).toEqual([]);
    expect(element.querySelector('[role=alert]')!.textContent).toContain('http://');

    type(linkInputs()[0], '  https://www.nps.gov/arch ');
    type(linkInputs()[1], 'Arches');
    await submit();
    expect(stop().links).toMatchObject([{ url: 'https://www.nps.gov/arch', title: 'Arches' }]);
    const anchor = element.querySelector('a')!;
    expect(anchor.getAttribute('href')).toBe('https://www.nps.gov/arch');
    expect(anchor.rel).toBe('noopener noreferrer');
    expect(element.querySelector('.domain')!.textContent!.trim()).toBe('nps.gov');

    await click(fixture, 'Edit link Arches');
    expect(linkInputs().map((i) => i.value)).toEqual(['https://www.nps.gov/arch', 'Arches']);
    type(linkInputs()[0], 'http://example.org/page');
    type(linkInputs()[1], '');
    await submit();
    expect(stop().links[0].url).toBe('http://example.org/page');
    expect(stop().links[0].title).toBeUndefined();
    expect(element.querySelector('.domain')!.textContent!.trim()).toBe('example.org');

    await click(fixture, 'Remove link example.org');
    expect(stop().links).toEqual([]);
    expect(element.querySelector('a')).toBeNull();
  });
});
