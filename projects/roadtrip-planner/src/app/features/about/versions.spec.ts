import { TestBed } from '@angular/core/testing';
import { RUNTIME_CONFIG, DEFAULT_RUNTIME_CONFIG } from '../../config/runtime-config';
import { VersionButton } from './version-button';
import { Versions } from './versions';

function answer(responses: Record<string, unknown>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const hit = Object.keys(responses).find((key) => url.endsWith(key));
    if (!hit || responses[hit] === null) return new Response('', { status: 404 });
    return Response.json(responses[hit]);
  });
}

describe('Versions', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });
  afterEach(() => vi.restoreAllMocks());

  const configure = (shareServerUrl: string) =>
    TestBed.configureTestingModule({
      providers: [
        { provide: RUNTIME_CONFIG, useValue: { ...DEFAULT_RUNTIME_CONFIG, shareServerUrl } },
      ],
    });

  it('lists the web app and the server', async () => {
    answer({
      '/version.json': { version: 'sha-aaa1111' },
      '/health': { ok: true, version: 'sha-bbb2222' },
    });
    configure('/server');
    const versions = TestBed.inject(Versions);
    await versions.refresh();
    expect(versions.web()).toBe('sha-aaa1111');
    expect(versions.services()).toEqual([
      { name: 'Web app', version: 'sha-aaa1111' },
      { name: 'Server', version: 'sha-bbb2222' },
    ]);
  });

  it('leaves out the server when the deployment has none, and marks what cannot be read', async () => {
    answer({ '/version.json': null });
    configure('');
    const versions = TestBed.inject(Versions);
    await versions.refresh();
    expect(versions.services()).toEqual([{ name: 'Web app', version: null }]);
  });

  it('shows the web build under the title and every service in a dialog', async () => {
    answer({
      '/version.json': { version: 'dev' },
      '/health': { ok: true, version: 'sha-bbb2222' },
    });
    configure('/server');
    const fixture = TestBed.createComponent(VersionButton);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const button = element.querySelector<HTMLButtonElement>('button')!;
    expect(button.textContent).toContain('dev');
    button.click();
    await fixture.whenStable();
    const text = element.querySelector('dialog')!.textContent!;
    expect(text).toContain('Web app');
    expect(text).toContain('sha-bbb2222');
  });
});
