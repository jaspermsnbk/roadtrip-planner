import { loadMapStyles } from './map-styles';

describe('loadMapStyles', () => {
  it('links the stylesheet once and resolves when it has loaded or failed', async () => {
    const page = document.implementation.createHTMLDocument();
    const first = loadMapStyles(page);
    expect(loadMapStyles(page)).toBe(first);
    const links = page.head.querySelectorAll('link[rel="stylesheet"]');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('maplibre.css');

    links[0].dispatchEvent(new Event('error'));
    await first;
  });
});
