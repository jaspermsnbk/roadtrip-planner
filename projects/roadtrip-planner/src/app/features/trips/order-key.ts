/**
 * Fractional ordering keys: strings that sort by code unit, with room for another between any two.
 * A random tail makes it unlikely that two editors inserting at the same spot pick the same key.
 */
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const VALID = /^[0-9a-z]*[1-9a-z]$/;

export const isOrderKey = (key: unknown): key is string =>
  typeof key === 'string' && VALID.test(key);

/** A key between `a` and `b`, where `''` sorts first and null means no upper bound. */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let shared = 0;
    while ((a[shared] ?? '0') === b[shared]) shared++;
    if (shared > 0) return b.slice(0, shared) + midpoint(a.slice(shared), b.slice(shared));
  }
  const low = a ? DIGITS.indexOf(a[0]) : 0;
  const high = b === null ? DIGITS.length : DIGITS.indexOf(b[0]);
  if (high - low > 1) return DIGITS[Math.round((low + high) / 2)];
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[low] + midpoint(a.slice(1), null);
}

const WIDTH = 6;

/**
 * The next key after `a`. Appending is the common case, so this counts up in a fixed width
 * instead of halving the space that is left, which keeps keys short.
 */
function after(a: string): string {
  const head = a.slice(0, WIDTH).padEnd(WIDTH, '0');
  let next = parseInt(head, 36) + 1;
  if (next % DIGITS.length === 0) next++;
  // Past the last key of this width, make the key longer instead.
  return next < DIGITS.length ** WIDTH ? next.toString(36).padStart(WIDTH, '0') : `${a}1`;
}

function randomTail(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(4));
  const tail = Array.from(bytes, (byte) => DIGITS[byte % DIGITS.length]).join('');
  return tail.replace(/0$/, '1');
}

/** A new key after `a` and before `b`; null means the start or end. Requires `a < b`. */
export function keyBetween(a: string | null, b: string | null): string {
  let key = b === null && a !== null ? after(a) : midpoint(a ?? '', b);
  // A prefix of `b` with a tail added could sort after `b`.
  while (b?.startsWith(key)) key = midpoint(key, b);
  return key + randomTail();
}
