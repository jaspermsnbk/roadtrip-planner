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

const SAVED_TILES = `roadtrip-offline-map:${base}#`;
const TILE_TIMEOUT_MS = 3000;

async function savedTile(request) {
  for (const name of await caches.keys()) {
    if (!name.startsWith(SAVED_TILES)) continue;
    const found = await caches.match(request, { cacheName: name, ignoreVary: true });
    if (found) return found;
  }
  return undefined;
}

async function tile(request) {
  const saved = await savedTile(request).catch(() => undefined);
  if (!saved) return network(request);
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(TILE_TIMEOUT_MS)]);
    const response = await network(request, { signal });
    // A redirect is an authenticating proxy's sign-in page.
    if (!response.ok || response.redirected) return saved;
    // Read here, so that a body that stalls or breaks off falls back too.
    const body = response.status === 204 ? null : await response.arrayBuffer();
    return new Response(body, response);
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
    event.request.mode !== 'navigate' &&
    // A download for offline use must come from the network.
    !event.request.headers.has('X-Roadtrip-Offline-Download')
  ) {
    event.respondWith(tile(event.request));
  }
});

importScripts('./ngsw-worker.js');
