const LINK_ID = 'maplibre-styles';
const TIMEOUT_MS = 10_000;
const loads = new WeakMap<Document, Promise<void>>();

/**
 * Adds MapLibre's stylesheet, once. Await it before creating an `<mgl-map>`. It resolves even if
 * the sheet fails or stalls, since a plain-looking map is better than none.
 */
export function loadMapStyles(document: Document): Promise<void> {
  let load = loads.get(document);
  if (!load) {
    load = new Promise((resolve) => {
      const link = document.createElement('link');
      link.id = LINK_ID;
      link.rel = 'stylesheet';
      link.href = 'maplibre.css';
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, TIMEOUT_MS);
      link.onload = link.onerror = done;
      document.head.append(link);
    });
    loads.set(document, load);
  }
  return load;
}
