import { parseLink } from '@roadtrip/core';

/** The host a link leads to, without `www.`; null if it is not a link the app accepts. */
export function linkDomain(url: string): string | null {
  try {
    parseLink({ id: 'check', url });
  } catch {
    return null;
  }
  // `hostname` leaves out any `user@` part, and shows look-alike letters as punycode.
  return new URL(url).hostname.replace(/^www\./, '');
}
