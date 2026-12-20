import { isOrderKey, keyBetween } from './order-key';

describe('keyBetween', () => {
  it('always lands strictly between its neighbours', () => {
    const keys: string[] = [];
    for (let i = 0; i < 1500; i++) {
      // Mostly random positions, plus runs at the start, the end and one fixed spot.
      const at = i < 200 ? 0 : i < 400 ? keys.length : i < 600 ? 1 : (i * 7919) % (keys.length + 1);
      const key = keyBetween(keys[at - 1] ?? null, keys[at] ?? null);
      expect(isOrderKey(key)).toBe(true);
      keys.splice(at, 0, key);
    }
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps keys short when appending', () => {
    let key: string | null = null;
    for (let i = 0; i < 1000; i++) key = keyBetween(key, null);
    expect(key!.length).toBeLessThanOrEqual(10);
  });

  it('can still append after the last key of the fixed width', () => {
    expect(keyBetween('zzzzzz', null) > 'zzzzzz').toBe(true);
  });

  it('works when the upper key barely exceeds the lower', () => {
    for (const [a, b] of [
      ['1', '11'],
      ['1', '101'],
      ['a', 'b'],
      [null, '01'],
    ] as const) {
      const key = keyBetween(a, b);
      expect((a ?? '') < key && key < b).toBe(true);
    }
  });
});
