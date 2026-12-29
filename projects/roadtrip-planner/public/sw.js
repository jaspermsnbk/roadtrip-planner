/*
 * The registered service worker: Angular's, kept away from what it must not handle. Requests to
 * other origins, or to the server and tiles a deployment puts beside the app, never reach it: nothing
 * here caches them, and OpenStreetMap's tiles may not be (its tile usage policy). The one exception
 * is the deployment's own tiles that the user saved for offline use (`features/offline`): when the
 * network cannot give one, the saved copy does.
 */
const base = new URL('./', self.location.href).pathname;

// An authenticating proxy whose session has ended refuses these, or sends a sign-in page. Failing
// the request instead makes Angular's worker answer with the copy it kept, not the defaults.
const SETTINGS = ['config.json', 'map-style.json', 'deploy/map-style.json'].map(
  (file) => base + file,
);
const network = self.fetch.bind(self);
self.fetch = async (input, init) => {
  const response = await network(input, init);
  const { pathname } = new URL(input.url ?? input, self.location.href);
  const signIn =
    response.status === 401 ||
    response.status === 403 ||
    (response.redirected && response.headers.get('Content-Type')?.startsWith('text/html'));
  if (signIn && SETTINGS.includes(pathname)) throw new TypeError('Sign-in required');
  return response;
};

const SAVED_TILES = `roadtrip-offline-map:${base}`;
const TILE_TIMEOUT_MS = 3000;

async function tile(request) {
  const saved = await caches
    .match(request, { cacheName: SAVED_TILES, ignoreVary: true })
    .catch(() => undefined);
  if (!saved) return network(request);
  try {
    const response = await network(request, { signal: AbortSignal.timeout(TILE_TIMEOUT_MS) });
    return response.ok ? response : saved;
  } catch {
    return saved;
  }
}

self.addEventListener('fetch', (event) => {
  const { origin, pathname } = new URL(event.request.url);
  if (
    origin !== self.location.origin ||
    pathname.startsWith(`${base}server/`) ||
    pathname.startsWith(`${base}tiles/`)
  ) {
    // Listeners added later, Angular's included, never see it.
    event.stopImmediatePropagation();
  }
  if (
    origin === self.location.origin &&
    pathname.startsWith(`${base}tiles/`) &&
    event.request.method === 'GET' &&
    event.request.mode !== 'navigate'
  ) {
    event.respondWith(tile(event.request));
  }
});

importScripts('./ngsw-worker.js');
