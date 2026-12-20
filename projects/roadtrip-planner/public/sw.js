/*
 * The registered service worker: Angular's, kept away from what it must not handle. Map tiles may
 * not be cached or prefetched (the OpenStreetMap tile usage policy), and requests to other origins,
 * or to the server and tiles a deployment puts beside the app, go to the network as if there were
 * no service worker.
 */
const base = new URL('./', self.location.href).pathname;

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
