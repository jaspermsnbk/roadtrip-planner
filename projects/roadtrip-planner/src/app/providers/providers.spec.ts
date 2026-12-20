import { TestBed } from '@angular/core/testing';
import { provideRouting, ROUTING_PROVIDER } from './routing.provider';

describe('provider stubs', () => {
  it('reject with a typed error until an adapter is wired', async () => {
    TestBed.configureTestingModule({ providers: [provideRouting()] });
    await expect(TestBed.inject(ROUTING_PROVIDER).route({ waypoints: [] })).rejects.toMatchObject({
      name: 'ProviderError',
      code: 'not-configured',
    });
  });
});
