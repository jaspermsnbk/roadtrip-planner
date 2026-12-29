import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DEFAULT_RUNTIME_CONFIG, RUNTIME_CONFIG } from '../config/runtime-config';
import { keepSettings } from './keep-settings';

const ORIGIN = 'https://trips.example';

describe('keepSettings', () => {
  const style = `${ORIGIN}/map-style.json`;

  function run(controller: object | null, mapStyleUrl = style) {
    TestBed.resetTestingModule();
    const worker = Object.assign(new EventTarget(), { controller });
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response());
    const window = {
      document: { baseURI: `${ORIGIN}/` },
      location: { origin: ORIGIN },
      navigator: { serviceWorker: worker },
      fetch,
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: DOCUMENT, useValue: { defaultView: window, querySelectorAll: () => [] } },
        { provide: RUNTIME_CONFIG, useValue: { ...DEFAULT_RUNTIME_CONFIG, mapStyleUrl } },
      ],
    });
    TestBed.runInInjectionContext(keepSettings);
    return { worker, asked: () => fetch.mock.calls.map(([url]) => url) };
  }

  it('asks for the settings files once the service worker takes charge', () => {
    const { worker, asked } = run(null);
    expect(asked()).toEqual([]);
    worker.dispatchEvent(new Event('controllerchange'));
    expect(asked()).toEqual([`${ORIGIN}/config.json`, style]);
  });

  it('asks at once when it already is in charge', () => {
    expect(run({}).asked()).toEqual([`${ORIGIN}/config.json`, style]);
  });

  it("leaves another origin's map style alone", () => {
    expect(run({}, 'https://tiles.example/style.json').asked()).toEqual([`${ORIGIN}/config.json`]);
  });
});
