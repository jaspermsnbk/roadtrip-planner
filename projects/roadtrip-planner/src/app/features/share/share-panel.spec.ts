import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { decodeShareTrip } from '@roadtrip/core';
import { DENVER, MOAB, setUp } from '../route-builder/test-setup.spec-helper';
import { SharePanel } from './share-panel';

async function start() {
  TestBed.configureTestingModule({ providers: [provideRouter([])] });
  const { store } = await setUp();
  const fixture = TestBed.createComponent(SharePanel);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const button = (label: string) =>
    [...element.querySelectorAll('button')].find((b) => b.textContent!.trim() === label)!;
  const field = () => element.querySelector<HTMLInputElement>('#share-link');
  const status = () => element.querySelector('[role="status"]')!.textContent!.trim();
  const create = async () => {
    button('Create share link').click();
    await vi.waitFor(() => expect(field()).not.toBeNull());
  };
  return { store, fixture, element, button, field, status, create };
}

describe('SharePanel', () => {
  it('offers no link for a trip without stops', async () => {
    const { button, element } = await start();
    expect(button('Create share link').disabled).toBe(true);
    expect(element.textContent).toContain('cannot be revoked');
  });

  it('makes a link with the trip in its fragment only', async () => {
    const { store, fixture, field, create } = await start();
    store.addStop(DENVER);
    await fixture.whenStable();
    await create();
    const url = new URL(field()!.value);
    expect(url.pathname).toBe('/share');
    expect(url.search).toBe('');
    expect(await decodeShareTrip(url.hash.slice(1))).toEqual(store.trip());
  });

  it('drops the link when the trip changes', async () => {
    const { store, fixture, field, create } = await start();
    store.addStop(DENVER);
    await fixture.whenStable();
    await create();
    store.addStop(MOAB);
    await fixture.whenStable();
    expect(field()).toBeNull();
  });

  it('says so when the trip changes while the link is being made', async () => {
    const { store, fixture, button, field, status } = await start();
    store.addStop(DENVER);
    await fixture.whenStable();
    button('Create share link').click();
    store.addStop(MOAB);
    await vi.waitFor(() => expect(status()).toContain('trip changed'));
    expect(field()).toBeNull();
  });

  it('copies the link, or selects it when copying is not available', async () => {
    const { store, fixture, button, field, status, create } = await start();
    store.addStop(DENVER);
    await fixture.whenStable();
    await create();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    button('Copy link').click();
    await vi.waitFor(() => expect(status()).toBe('Link copied.'));
    expect(writeText).toHaveBeenCalledWith(field()!.value);

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    button('Copy link').click();
    await vi.waitFor(() => expect(status()).toContain('copy it yourself'));
    expect(field()!.selectionEnd).toBe(field()!.value.length);
    Reflect.deleteProperty(navigator, 'clipboard');
  });
});
