import { getVersion } from 'maplibre-gl';

const LINK_ID = 'maplibre-styles';
const TIMEOUT_MS = 10_000;
const loads = new WeakMap<Document, Promise<void>>();

/**
 * Adds MapLibre's stylesheet, once. Await it before creating an `<mgl-map>`. It resolves even if
 * the sheet fails or stalls, since a plain-looking map is better than none; the next call then
 * tries again.
 */
export function loadMapStyles(document: Document): Promise<void> {
  let load = loads.get(document);
  if (!load) {
    load = new Promise((resolve) => {
      document.getElementById(LINK_ID)?.remove();
      const link = document.createElement('link');
      link.id = LINK_ID;
      link.rel = 'stylesheet';
      // The file name is not hashed; the version keeps an upgrade from being served old styles.
      link.href = `maplibre.css?v=${getVersion()}`;
      const done = (loaded: boolean) => {
        clearTimeout(timer);
        if (!loaded) loads.delete(document);
        resolve();
      };
      const timer = setTimeout(() => done(false), TIMEOUT_MS);
      link.onload = () => done(true);
      link.onerror = () => {
        link.remove();
        done(false);
      };
      document.head.append(link);
    });
    loads.set(document, load);
  }
  return load;
}
