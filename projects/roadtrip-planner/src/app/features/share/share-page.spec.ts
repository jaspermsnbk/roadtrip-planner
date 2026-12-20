import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { createStop, createTrip, encodeShareTrip } from '@roadtrip/core';
import { BehaviorSubject } from 'rxjs';
import SharePage from './share-page';

const trip = createTrip({
  now: '2026-05-01T12:00:00.000Z',
  name: '<b>Utah</b>',
  settings: { departureDate: '2026-05-02', travelers: 3 },
  stops: [
    createStop({
      name: 'Moab',
      location: { lng: -109.55, lat: 38.573 },
      overnight: true,
      visitMinutes: 90,
      note: 'Arches at dawn',
      links: [{ id: 'l1', url: 'https://example.com/guide', title: 'Guide' }],
      costs: [{ id: 'c1', category: 'lodging', amount: 120.5, label: 'Camp' }],
    }),
  ],
});

async function open(fragment: string | null) {
  const fragments = new BehaviorSubject(fragment);
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: ActivatedRoute, useValue: { fragment: fragments } }],
  });
  const fixture = TestBed.createComponent(SharePage);
  const element = fixture.nativeElement as HTMLElement;
  const text = () => element.textContent!.replace(/\s+/g, ' ');
  return { element, text, fragments };
}

describe('SharePage', () => {
  it('shows the trip in the fragment, as text and without edit controls', async () => {
    const { element, text } = await open(await encodeShareTrip(trip));
    await vi.waitFor(() => expect(element.querySelector('h1')?.textContent).toBe('<b>Utah</b>'));
    for (const shown of [
      'May 2, 2026',
      'Travelers3',
      '1. Moab',
      'Overnight stay',
      'Time at stop: 1 h 30 min',
      'Arches at dawn',
      'Camp (Lodging): $120.50',
    ]) {
      expect(text()).toContain(shown);
    }
    const link = element.querySelector<HTMLAnchorElement>('li li a')!;
    expect(link.href).toBe('https://example.com/guide');
    expect(link.rel).toBe('noopener noreferrer');
    expect(element.querySelector('input, textarea, select')).toBeNull();
  });

  it('explains a damaged link, then shows one opened after it', async () => {
    const { element, text, fragments } = await open('1.nonsense');
    await vi.waitFor(() => expect(text()).toContain('incomplete or damaged'));
    expect(element.querySelector('[role="alert"]')).not.toBeNull();

    fragments.next(await encodeShareTrip(trip));
    await vi.waitFor(() => expect(text()).toContain('1. Moab'));
  });

  it('explains an address without a trip', async () => {
    const { text } = await open(null);
    await vi.waitFor(() => expect(text()).toContain('no trip in this address'));
  });
});
