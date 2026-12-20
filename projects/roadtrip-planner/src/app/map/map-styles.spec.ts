import { loadMapStyles } from './map-styles';

describe('loadMapStyles', () => {
  const link = (page: Document) =>
    page.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]');

  it('links the versioned stylesheet once', async () => {
    const page = document.implementation.createHTMLDocument();
    const first = loadMapStyles(page);
    expect(loadMapStyles(page)).toBe(first);
    expect(link(page)).toHaveLength(1);
    expect(link(page)[0].getAttribute('href')).toMatch(/^maplibre\.css\?v=\d+\.\d+/);

    link(page)[0].dispatchEvent(new Event('load'));
    await first;
    expect(loadMapStyles(page)).toBe(first);
  });

  it('resolves when loading fails, and tries again next time', async () => {
    const page = document.implementation.createHTMLDocument();
    const first = loadMapStyles(page);
    link(page)[0].dispatchEvent(new Event('error'));
    await first;
    expect(link(page)).toHaveLength(0);

    expect(loadMapStyles(page)).not.toBe(first);
    expect(link(page)).toHaveLength(1);
  });
});
