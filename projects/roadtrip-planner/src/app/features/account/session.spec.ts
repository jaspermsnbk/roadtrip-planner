import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DEFAULT_RUNTIME_CONFIG, RUNTIME_CONFIG } from '../../config/runtime-config';
import { AccountBar } from './account-bar';
import { Session, SignInRequiredError, dropSignInMarker } from './session';

const ORIGIN = 'https://trips.example';
const ADA = { id: 'abc', name: 'Ada', email: 'ada@example.com' };
/** What `redirect: 'manual'` gives for a redirect; it cannot be built. */
const redirected = () =>
  ({ type: 'opaqueredirect', status: 0, ok: false, clone: () => null }) as unknown as Response;

describe('Session', () => {
  let server: ReturnType<typeof vi.fn<typeof fetch>>;
  let assign: ReturnType<typeof vi.fn>;
  let online: (() => void) | undefined;

  function setUp(
    config: { shareServerUrl?: string; signOutUrl?: string; mapStyleUrl?: string } = {},
    serviceWorker?: EventTarget & { controller: object | null },
  ) {
    assign = vi.fn();
    const window = {
      document: {
        baseURI: `${ORIGIN}/`,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
      navigator: { serviceWorker },
      fetch: server,
      location: { href: `${ORIGIN}/trips?a=1#top`, origin: ORIGIN, assign },
      addEventListener: (_type: string, listener: () => void) => (online = listener),
      removeEventListener: () => undefined,
    };
    // Only `defaultView` is swapped out: Angular needs the real document to render.
    const fake = new Proxy(document, {
      get: (target, key) => {
        if (key === 'defaultView') return window;
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: DOCUMENT, useValue: fake },
        {
          provide: RUNTIME_CONFIG,
          useValue: { ...DEFAULT_RUNTIME_CONFIG, shareServerUrl: `${ORIGIN}/server`, ...config },
        },
      ],
    });
  }

  async function show() {
    const fixture = TestBed.createComponent(AccountBar);
    await TestBed.inject(Session).refresh();
    await fixture.whenStable();
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }

  beforeEach(() => {
    server = vi.fn<typeof fetch>(async () => Response.json({ user: ADA }));
  });

  it('asks nothing and shows nothing without a server on its own origin', async () => {
    for (const shareServerUrl of ['', 'https://other.example']) {
      TestBed.resetTestingModule();
      setUp({ shareServerUrl });
      const { element } = await show();
      expect(element.textContent?.trim()).toBe('');
      expect(TestBed.inject(Session).status()).toBe('unknown');
    }
    expect(server).not.toHaveBeenCalled();
  });

  it('shows nothing when the server reports no user', async () => {
    server.mockImplementation(async () => Response.json({ user: null }));
    setUp();
    const { element } = await show();
    expect(TestBed.inject(Session).status()).toBe('anonymous');
    expect(element.textContent?.trim()).toBe('');
  });

  it('stays unknown when the answer is not from such a server', async () => {
    for (const answer of [
      () => new Response('<!doctype html>'),
      () => new Response('', { status: 404 }),
      () => Response.json({}),
    ]) {
      TestBed.resetTestingModule();
      server.mockImplementation(async () => answer());
      setUp();
      const { element } = await show();
      expect(TestBed.inject(Session).status()).toBe('unknown');
      expect(element.textContent?.trim()).toBe('');
    }
  });

  it('shows the user, with a sign-out link only when there is an address', async () => {
    setUp();
    let { element } = await show();
    expect(element.textContent).toContain('Signed in as Ada');
    expect(element.querySelector('a')).toBeNull();
    expect(TestBed.inject(Session).user()).toEqual(ADA);
    expect(server).toHaveBeenCalledWith(
      `${ORIGIN}/server/api/me`,
      expect.objectContaining({ credentials: 'same-origin', redirect: 'manual' }),
    );

    TestBed.resetTestingModule();
    setUp({ signOutUrl: 'https://auth.example/logout' });
    ({ element } = await show());
    expect(element.querySelector('a')?.getAttribute('href')).toBe('https://auth.example/logout');

    // On the app's own origin the service worker would answer with the app.
    TestBed.resetTestingModule();
    setUp({ signOutUrl: `${ORIGIN}/oauth2/sign_out` });
    ({ element } = await show());
    expect(element.querySelector('a')?.getAttribute('href')).toBe(
      `${ORIGIN}/oauth2/sign_out?ngsw-bypass=`,
    );
  });

  it('falls back to the email address', async () => {
    server.mockImplementation(async () => Response.json({ user: { ...ADA, name: null } }));
    setUp();
    expect((await show()).element.textContent).toContain('Signed in as ada@example.com');
  });

  it('keeps the user while the server cannot be reached', async () => {
    setUp();
    const { element, fixture } = await show();
    server.mockImplementation(async () => Promise.reject(new TypeError('offline')));
    await TestBed.inject(Session).refresh();
    await fixture.whenStable();
    expect(element.textContent).toContain('Signed in as Ada');
  });

  it.each([
    ['redirected', redirected],
    ['refused by the proxy', () => Response.json({ status: 401 }, { status: 401 })],
    ['forbidden by the proxy', () => new Response('no', { status: 403 })],
  ])('says so when a request is %s, and offers a full page load', async (_name, answer) => {
    setUp();
    const { element, fixture } = await show();
    server.mockImplementation(async () => answer());
    await expect(TestBed.inject(Session).fetch('/api/x')).rejects.toThrow(SignInRequiredError);
    await fixture.whenStable();
    expect(TestBed.inject(Session).status()).toBe('expired');
    expect(TestBed.inject(Session).user()).toBeNull();
    expect(element.textContent).not.toContain('Signed in as');
    expect(element.textContent).toContain('your session has ended');

    element.querySelector('button')!.click();
    expect(assign).toHaveBeenCalledWith(`${ORIGIN}/trips?a=1&ngsw-bypass=#top`);
  });

  it('returns the server’s own refusals', async () => {
    setUp();
    await show();
    server.mockImplementation(async () =>
      Response.json({ error: { code: 'origin-not-allowed' } }, { status: 403 }),
    );
    expect((await TestBed.inject(Session).fetch('/api/x')).status).toBe(403);
    expect(TestBed.inject(Session).status()).toBe('signed-in');
  });

  it('stays in the app when offline, and asks again once online', async () => {
    server.mockImplementation(async () => redirected());
    setUp();
    const { element, fixture } = await show();
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    element.querySelector('button')!.click();
    await fixture.whenStable();
    expect(assign).not.toHaveBeenCalled();
    expect(element.textContent).toContain('You are offline');
    onLine.mockRestore();
    // The browser says it is back: the note goes without another press.
    globalThis.dispatchEvent(new Event('online'));
    await fixture.whenStable();
    expect(element.textContent).not.toContain('You are offline');

    server.mockImplementation(async () => Response.json({ user: ADA }));
    online!();
    await TestBed.inject(Session).refresh();
    await fixture.whenStable();
    expect(element.textContent).toContain('Signed in as Ada');
  });

  it('has the service worker keep the settings files once it is in charge', async () => {
    const worker = Object.assign(new EventTarget(), { controller: null as object | null });
    const mapStyleUrl = new URL('map-style.json', ORIGIN).href;
    setUp({ mapStyleUrl }, worker);
    await show();
    const asked = () => server.mock.calls.map(([url]) => url).filter((url) => url === mapStyleUrl);
    expect(asked()).toEqual([]);
    worker.dispatchEvent(new Event('controllerchange'));
    expect(asked()).toEqual([mapStyleUrl]);
    expect(server).toHaveBeenCalledWith(`${ORIGIN}/config.json`, expect.anything());

    TestBed.resetTestingModule();
    server.mockClear();
    setUp({ mapStyleUrl }, Object.assign(new EventTarget(), { controller: {} }));
    await show();
    expect(asked()).toEqual([mapStyleUrl]);

    // Another origin's style is not the service worker's to keep.
    TestBed.resetTestingModule();
    server.mockClear();
    setUp({ mapStyleUrl: 'https://tiles.example/style.json' }, worker);
    await show();
    worker.dispatchEvent(new Event('controllerchange'));
    expect(server.mock.calls.map(([url]) => url)).toEqual([
      `${ORIGIN}/server/api/me`,
      `${ORIGIN}/config.json`,
    ]);
  });

  it('removes the sign-in marker from the address, and nothing else', () => {
    const replaceState = vi.fn();
    const window = (href: string) =>
      ({ location: { href }, history: { state: null, replaceState } }) as unknown as Window;
    dropSignInMarker(window(`${ORIGIN}/share?a=1#1.abc`));
    expect(replaceState).not.toHaveBeenCalled();
    dropSignInMarker(window(`${ORIGIN}/share?a=1&ngsw-bypass=#1.abc`));
    expect(String(replaceState.mock.calls[0][2])).toBe(`${ORIGIN}/share?a=1#1.abc`);
  });
});
