import { TolerantUrlSerializer } from './url-serializer';

describe('TolerantUrlSerializer', () => {
  const serializer = new TolerantUrlSerializer();

  it.each(['1.abc%', '1.abc%zz', '1.abc%E0%A4'])('keeps the broken fragment %s', (fragment) => {
    const tree = serializer.parse(`/share#${fragment}`);
    expect(tree.fragment).toBe(fragment);
    expect(serializer.serialize(tree)).toContain('/share#1.abc%');
  });

  it('reads good addresses as usual', () => {
    expect(serializer.parse('/share#a%20b').fragment).toBe('a b');
  });
});
