/*
 * The registered service worker: Angular's, kept away from what it must not handle. Map tiles may
 * not be cached or prefetched (the OpenStreetMap tile usage policy), and requests to other origins,
 * or to the server and tiles a deployment puts beside the app, go to the network as if there were
 * no service worker.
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
});

importScripts('./ngsw-worker.js');
