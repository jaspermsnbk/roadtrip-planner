/**
 * The service worker exists only in a production build, so this builds one and serves it itself.
 * Playwright's routes do not reach what a service worker fetches, so this server hands out a blank
 * map style of its own: nothing here may ask for OpenStreetMap tiles.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';
import { stubServices } from './stubs';

const TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mjs': 'text/javascript',
  '.mvt': 'application/x-protobuf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};
const BLANK_STYLE = JSON.stringify({ version: 8, sources: {}, layers: [] });

let directory: string;
let server: Server;
let address: string;
/** Stands for no network: every connection is dropped. */
let down = false;
/** Tiles send their headers and then no more. */
let stall = false;
/** Files served in place of the built ones. */
const replaced = new Map<string, string>();
/**
 * Stands for forward auth over everything, when set: without the session cookie, page loads go to a
 * sign-in page on another origin, and other requests either follow them there or are refused.
 */
let forwardAuth: 'redirects' | 'refuses' | null = null;
/** The requests forward auth did not let through. */
const refused: string[] = [];
let signIn: Server;
let signInAddress: string;

const COOKIE = 'session=1';
const USER = JSON.stringify({ user: { id: 'abc', name: 'Ada', email: null } });

/** Whether forward auth answered the request. */
function turnedAway(request: IncomingMessage, response: ServerResponse): boolean {
  if (!forwardAuth || request.headers.cookie?.includes(COOKIE)) return false;
  refused.push(request.url!);
  if (forwardAuth === 'refuses' && request.headers['sec-fetch-mode'] !== 'navigate') {
    response.writeHead(401).end();
  } else {
    const back = encodeURIComponent(address + request.url);
    response.writeHead(307, { Location: `${signInAddress}/login?rd=${back}` }).end();
  }
  return true;
}

async function listen(listener: Server): Promise<string> {
  await new Promise<void>((done) => listener.listen(0, done));
  return `http://localhost:${(listener.address() as AddressInfo).port}`;
}

test.use({ serviceWorkers: 'allow' });
// Each test installs the whole app, some several times over.
test.describe.configure({ mode: 'serial', timeout: 90_000 });
// One build is enough: nothing here depends on the screen size.
test.skip(({ isMobile }) => isMobile, 'covered on desktop');

test.beforeAll(async () => {
  test.setTimeout(240_000);
  directory = mkdtempSync(join(tmpdir(), 'roadtrip-pwa-'));
  execFileSync('pnpm', ['exec', 'ng', 'build', '--output-path', directory], { timeout: 180_000 });
  const root = join(directory, 'browser');
  server = createServer(async (request, response) => {
    if (down) {
      request.socket.destroy();
      return;
    }
    if (turnedAway(request, response)) return;
    const { pathname } = new URL(request.url!, 'http://localhost');
    if (stall && pathname.startsWith('/tiles/basemap/')) {
      response.writeHead(200, { 'Content-Type': TYPES['.mvt'], 'Content-Length': '100' });
      response.write('part');
      return;
    }
    if (pathname === '/server/api/me') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(USER);
      return;
    }
    const file = extname(pathname) ? pathname.slice(1) : 'index.html';
    try {
      const body =
        replaced.get(file) ??
        (file === 'map-style.json'
          ? BLANK_STYLE
          : // An empty tile is a valid one.
            file.startsWith('tiles/basemap/')
            ? ''
            : await readFile(join(root, file)));
      response.writeHead(200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  address = await listen(server);
  // Signs anyone in at once. Cookies ignore the port, so the app's server gets this one too.
  signIn = createServer((request, response) => {
    const back = new URL(request.url!, 'http://localhost').searchParams.get('rd')!;
    response.writeHead(302, { 'Set-Cookie': `${COOKIE}; Path=/`, Location: back }).end();
  });
  signInAddress = await listen(signIn);
});

test.afterAll(() => {
  server?.closeAllConnections();
  server?.close();
  signIn?.closeAllConnections();
  signIn?.close();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

test.beforeEach(() => {
  down = false;
  stall = false;
  forwardAuth = null;
  replaced.clear();
  refused.length = 0;
});

/** Longer than the default: the map draws in software, beside the other workers. */
const mapReady = (page: Page) =>
  expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready', {
    timeout: 20_000,
  });

/** Waits until the service worker controls the page and has the whole app, and `others`. */
async function waitForApp(page: Page, others: string[] = []): Promise<void> {
  const { assetGroups } = JSON.parse(
    await readFile(join(directory, 'browser', 'ngsw.json'), 'utf8'),
  ) as { assetGroups: { urls: string[] }[] };
  const wanted = [...assetGroups.flatMap(({ urls }) => urls), ...others];
  // Polled from here: `waitForFunction` takes an async predicate's promise for a yes.
  await expect
    .poll(
      () =>
        page.evaluate(
          async (urls) =>
            !!navigator.serviceWorker.controller &&
            (await Promise.all(urls.map((url) => caches.match(url, { ignoreSearch: true })))).every(
              Boolean,
            ),
          wanted,
        ),
      // Registration waits up to 30 s for the app to be idle.
      { timeout: 45_000 },
    )
    .toBe(true);
}

async function install(page: Page): Promise<void> {
  await page.goto(address);
  await mapReady(page);
  await waitForApp(page);
  // Once more, loaded through it from the start.
  await page.reload();
  await mapReady(page);
}

const cached = (page: Page) =>
  page.evaluate(async () => {
    const names = await caches.keys();
    const requests = await Promise.all(names.map(async (name) => (await caches.open(name)).keys()));
    return requests.flat().map(({ url }) => url);
  });

test('can be installed', async ({ page, context }) => {
  await install(page);
  const session = await context.newCDPSession(page);
  const manifest = await session.send('Page.getAppManifest');
  expect(manifest.errors).toEqual([]);
  const { installabilityErrors } = await session.send('Page.getInstallabilityErrors');
  // Test contexts keep nothing, like a private window.
  expect(installabilityErrors.filter(({ errorId }) => errorId !== 'in-incognito')).toEqual([]);
});

test('opens without a network after one visit, map included', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(address);
  await mapReady(page);
  // No reload: the worker takes over the first page, which then has it keep the settings files.
  await waitForApp(page, ['/config.json', '/map-style.json']);

  down = true;
  await page.reload();
  await mapReady(page);
  await expect(page.getByRole('heading', { name: 'Route' })).toBeVisible();
  // MapLibre's unhashed stylesheet, asked for with a version query, came from the cache.
  await expect(page.locator('.maplibregl-ctrl-bottom-right')).toHaveCSS('position', 'absolute');
  await page.goto(`${address}/trips`);
  await expect(page.getByRole('heading', { name: 'Trips', level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});

test('takes a changed config.json at once, and keeps a copy', async ({ page }) => {
  await install(page);

  // As the self-hosted stack does: its own config.json, pointing at its own map style.
  replaced.set('config.json', JSON.stringify({ mapStyleUrl: 'deploy/map-style.json' }));
  replaced.set('deploy/map-style.json', BLANK_STYLE);
  const style = page.waitForRequest(`${address}/deploy/map-style.json`);
  await page.reload();
  await style;
  await mapReady(page);

  down = true;
  const again = page.waitForRequest(`${address}/deploy/map-style.json`);
  await page.reload();
  await again;
  await mapReady(page);
});

test('leaves other origins, the server and tiles alone', async ({ page, context }) => {
  await install(page);
  // A route sees a request only if no service worker has taken it up.
  await context.route('https://elsewhere.invalid/**', (route) =>
    route.fulfill({ body: 'routed', headers: { 'Access-Control-Allow-Origin': '*' } }),
  );
  const answer = await page.evaluate(async () =>
    (await fetch('https://elsewhere.invalid/tile.png')).text(),
  );
  expect(answer).toBe('routed');
  replaced.set('tiles/0.png', 'tile');
  replaced.set('server/data.json', '{}');
  await page.evaluate(async () => {
    await fetch('tiles/0.png');
    await fetch('server/data.json');
  });
  const urls = await cached(page);
  expect(urls.filter((url) => !url.startsWith(address))).toEqual([]);
  expect(urls.filter((url) => /\/(tiles|server)\//.test(url))).toEqual([]);
  // Nor is a page there answered with the app.
  replaced.set('server/index.html', '');
  const response = await page.goto(`${address}/server/health`);
  expect(response!.fromServiceWorker()).toBe(false);
});

test('saves the map along the route, and shows the trip without a network', async ({
  page,
  context,
}) => {
  // As a deployment with its own PMTiles server does.
  const template = `${address}/tiles/basemap/{z}/{x}/{y}.mvt`;
  replaced.set('tiles/basemap.json', JSON.stringify({ tiles: [template], maxzoom: 14 }));
  const style = {
    version: 8,
    sources: { basemap: { type: 'vector', url: `${address}/tiles/basemap.json` } },
    layers: [{ id: 'water', type: 'fill', source: 'basemap', 'source-layer': 'water' }],
  };
  // Playwright's routes do reach the service worker's requests for the style: answer in place of
  // the fixtures' blank one, and fail like the server once it is down.
  await context.route('**/map-style.json', (route) =>
    down ? route.abort() : route.fulfill({ json: style }),
  );
  await stubServices(page);
  await install(page);
  for (const name of ['Denver', 'Moab']) {
    await page.getByRole('combobox', { name: 'Add a stop by name' }).fill(name);
    await page.getByRole('option', { name }).click();
  }
  const panel = page.getByRole('region', { name: 'Offline' });
  await expect(panel).toContainText('The map is not saved on this device.');
  // Looking at the map keeps nothing by itself.
  expect((await cached(page)).filter((url) => url.includes('/tiles/'))).toEqual([]);

  await panel.getByRole('button', { name: 'Save map for offline' }).click();
  await expect(panel).toContainText('Map saved for', { timeout: 60_000 });
  await expect(panel).toContainText('It shows streets along the route.');
  await expectNoAxeViolations(page);
  const tiles = (await cached(page)).filter((url) => url.includes('/tiles/basemap/'));
  expect(tiles.length).toBeGreaterThan(100);
  expect(tiles.filter((url) => !url.startsWith(`${address}/tiles/`))).toEqual([]);

  // An update without a network fails, and leaves the saved map as it was.
  down = true;
  await panel.getByRole('button', { name: 'Update offline map' }).click();
  await expect(panel.getByRole('alert')).toBeVisible({ timeout: 30_000 });
  await expect(panel).toContainText('Map saved for');
  const kept = (await cached(page)).filter((url) => url.includes('/tiles/basemap/'));
  expect(kept.sort()).toEqual([...tiles].sort());

  // As does one that is cancelled part way.
  down = false;
  stall = true;
  await panel.getByRole('button', { name: 'Update offline map' }).click();
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(panel.getByRole('button', { name: 'Update offline map' })).toBeVisible();
  await expect
    .poll(async () => (await cached(page)).filter((url) => url.includes('/tiles/basemap/')).length)
    .toBe(tiles.length);

  // A tile whose body stops short, or that a sign-in redirect answers, is taken from the copy.
  const body = (url: string) =>
    page.evaluate(async (url) => (await (await fetch(url)).text()).length, url);
  expect(await body(tiles[0])).toBe(0);
  stall = false;
  forwardAuth = 'redirects';
  replaced.set('server/login', 'sign in');
  await context.clearCookies();
  const proxy = signInAddress;
  signInAddress = `${address}/server`;
  expect(await body(tiles[0])).toBe(0);
  forwardAuth = null;
  signInAddress = proxy;

  down = true;
  await page.route('http://localhost:8002/**', (route) => route.abort());
  // The map's own requests, from its web worker, are answered from what was saved.
  const tile = page.waitForResponse(
    (response) => response.url().includes('/tiles/basemap/') && response.ok(),
  );
  await page.reload();
  expect((await tile).fromServiceWorker()).toBe(true);
  await mapReady(page);
  const trip = page.getByRole('region', { name: 'Trip details' });
  await expect(trip.getByRole('list', { name: 'Stops' }).locator('li')).toHaveCount(2);
  // The route kept from before stands in for the router.
  await expect(trip).toContainText('Total: 100 mi, 1 h');
  const answered = (url: string) =>
    page.evaluate(
      (url) =>
        fetch(url).then(
          (response) => response.ok,
          () => false,
        ),
      url,
    );
  expect(await answered(tiles[0])).toBe(true);
  // Far from the route: never saved.
  expect(await answered(template.replace('{z}/{x}/{y}', '14/1/1'))).toBe(false);

  await context.setOffline(true);
  await expect(panel).toContainText('You are offline.');
  await context.setOffline(false);

  await panel.getByRole('button', { name: 'Remove offline map' }).click();
  await expect(panel).toContainText('The map is not saved on this device.');
  await expect
    .poll(async () => (await cached(page)).filter((url) => url.includes('/tiles/')))
    .toEqual([]);
});
/** The account page is what names the user. Ends on the planner. */
async function expectSignedIn(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Account', exact: true }).click({ timeout: 20_000 });
  await expect(page.locator('app-account-page dd').first()).toHaveText('Ada', { timeout: 20_000 });
  await page.getByRole('link', { name: 'Planner' }).click();
}

/** Publishes a changed build, and has the service worker look for it. */
async function offerNewVersion(page: Page): Promise<void> {
  const built = (name: string) => readFile(join(directory, 'browser', name), 'utf8');
  const index = (await built('index.html')).replace('<title>', '<title>New ');
  const manifest = JSON.parse(await built('ngsw.json')) as { hashTable: Record<string, string> };
  manifest.hashTable['/index.html'] = createHash('sha1').update(index).digest('hex');
  replaced.set('index.html', index);
  replaced.set('ngsw.json', JSON.stringify(manifest));

  // What `SwUpdate.checkForUpdate` sends.
  await page.evaluate(() =>
    navigator.serviceWorker.controller!.postMessage({ action: 'CHECK_FOR_UPDATES', nonce: 1 }),
  );
}

test('offers a new version and takes it on reload', async ({ page }) => {
  await install(page);
  await offerNewVersion(page);
  const reload = page.getByRole('button', { name: 'Reload' });
  await expect(reload).toBeVisible({ timeout: 30_000 });
  await expectNoAxeViolations(page);
  const loaded = page.waitForEvent('load');
  await reload.click();
  await loaded;
  await mapReady(page);
  await expect(reload).toBeHidden();
});

test('keeps the settings files as good as for ever', async () => {
  // A leading slash would miss them on a subpath deployment.
  const source = JSON.parse(
    await readFile('projects/roadtrip-planner/ngsw-config.json', 'utf8'),
  ) as { dataGroups: { urls: string[] }[] };
  expect(
    source.dataGroups.flatMap(({ urls }) => urls).filter((url) => url.startsWith('/')),
  ).toEqual([]);
  const { dataGroups } = JSON.parse(
    await readFile(join(directory, 'browser', 'ngsw.json'), 'utf8'),
  ) as { dataGroups: { name: string; maxAge: number }[] };
  const settings = dataGroups.find(({ name }) => name.includes('deployment-settings'));
  // Past this age the copy would be dropped, and an ended session leave the app with the defaults.
  expect(settings!.maxAge).toBeGreaterThanOrEqual(3650 * 24 * 60 * 60 * 1000);
});

for (const mode of ['redirects', 'refuses'] as const) {
  test(`offers sign-in after one visit, when forward auth ${mode}`, async ({ page, context }) => {
    forwardAuth = mode;
    replaced.set('config.json', JSON.stringify({ shareServerUrl: 'server' }));
    await page.goto(address);
    await expectSignedIn(page);
    // No reload: the worker takes over the first page, which then has it keep what it needs.
    await waitForApp(page, ['/config.json', '/map-style.json']);

    await context.clearCookies();
    await page.reload();
    await mapReady(page);
    await expect(page.getByText('your session has ended')).toBeVisible();
    await page.getByRole('button', { name: 'Sign in again' }).click();
    await expectSignedIn(page);
  });
}

for (const mode of ['redirects', 'refuses'] as const) {
  test(`works behind forward auth that ${mode} once the session ends`, async ({
    page,
    context,
  }) => {
    forwardAuth = mode;
    replaced.set('config.json', JSON.stringify({ shareServerUrl: 'server' }));

    // Before the service worker has a copy, the manifest comes from the network: it is asked for
    // with the session cookie, or the proxy would answer with its sign-in page.
    await page.goto(address);
    const first = await context.newCDPSession(page);
    const { data, errors } = await first.send('Page.getAppManifest');
    expect(errors).toEqual([]);
    expect(data).toContain('"Road Trip Planner"');
    expect(refused.filter((url) => url.includes('manifest'))).toEqual([]);

    await install(page);
    await expectSignedIn(page);

    // The service worker's script can be fetched again.
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.ready).update();
    });

    // The session ends: the app still opens from the service worker, and says so.
    await context.clearCookies();
    const response = await page.reload();
    expect(response!.fromServiceWorker()).toBe(true);
    await mapReady(page);
    const message = page.getByText('your session has ended');
    await expect(message).toBeVisible();

    // Signing in again goes past the service worker to the proxy.
    const signedIn = page.waitForRequest((request) => request.url().startsWith(signInAddress));
    await page.getByRole('button', { name: 'Sign in again' }).click();
    await signedIn;
    await expectSignedIn(page);
    await expect(message).toBeHidden();
    await expect(page).toHaveURL(`${address}/`);

    // A new version still gets through.
    await offerNewVersion(page);
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible({ timeout: 30_000 });

    down = true;
    await page.reload();
    await mapReady(page);
    await expect(message).toBeHidden();
  });
}
