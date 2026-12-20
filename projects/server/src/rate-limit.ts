const WINDOW_MS = 60_000;
const MAX_CLIENTS = 10_000;

/** A fixed one-minute window per client, held in memory with a bound on the number of clients. */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds to wait, or 0 when the request is allowed. */
  take(client: string): number {
    const now = this.now();
    let window = this.windows.get(client);
    if (!window || now - window.start >= WINDOW_MS) {
      this.windows.delete(client);
      // The oldest window goes first.
      if (this.windows.size >= MAX_CLIENTS) {
        this.windows.delete(this.windows.keys().next().value!);
      }
      window = { start: now, count: 0 };
      this.windows.set(client, window);
    }
    if (window.count >= this.limit) return Math.ceil((window.start + WINDOW_MS - now) / 1000);
    window.count++;
    return 0;
  }
}

/** One key per IPv4 address, or per IPv6 /64, which one customer usually has to themselves. */
export function clientKey(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1];
  if (!address.includes(':')) return address;
  const [head, tail] = address.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const last = tail ? tail.split(':') : [];
    groups.push(...Array<string>(Math.max(0, 8 - groups.length - last.length)).fill('0'), ...last);
  }
  return groups.slice(0, 4).join(':');
}
