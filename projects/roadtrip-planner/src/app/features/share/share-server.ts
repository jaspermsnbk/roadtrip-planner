import { DOCUMENT, Service, computed, inject, signal } from '@angular/core';
import { decodeShareTrip, encodeShareTrip, type Trip } from '@roadtrip/core';
import { RUNTIME_CONFIG } from '../../config/runtime-config';

const ADDRESS_KEY = 'roadtrip:share-server';
const LINKS_KEY = 'roadtrip:shares';
const TIMEOUT_MS = 15_000;
const ID = /^[\w-]{22}$/;

/** A link made from this browser. The token is what revokes it, so it stays here. */
export interface PublishedLink {
  readonly id: string;
  readonly token: string;
  readonly server: string;
  readonly name: string;
  /** ISO 8601. */
  readonly createdAt: string;
}

/** The message is fit to show the user. */
export class ShareServerError extends Error {
  override readonly name = 'ShareServerError';
}

/** An http or https base address without a trailing slash, or null. */
export function serverAddress(text: string): string | null {
  const value = text.trim();
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) return null;
  return url.href.replace(/\/+$/, '');
}

/** What follows `#` in a link to a trip on a share server; null for any other fragment. */
export function parseServerFragment(
  fragment: string,
): { id: string; server: string | null } | null {
  const match = /^id=([\w-]{22})(?:&server=(.+))?$/.exec(fragment);
  if (!match) return null;
  const [, id, server] = match;
  if (server === undefined) return { id, server: null };
  const address = serverAddress(server);
  return address ? { id, server: address } : null;
}

/** The optional share server: where it is, and the links stored on it from this browser. */
@Service()
export class ShareServer {
  private readonly document = inject(DOCUMENT);
  private readonly configured = serverAddress(inject(RUNTIME_CONFIG).shareServerUrl) ?? '';
  private readonly chosen = signal(serverAddress(this.read(ADDRESS_KEY) ?? '') ?? '');

  /** The user's choice, else the deployment's; '' when there is neither. */
  readonly address = computed(() => this.chosen() || this.configured);
  readonly links = signal(this.storedLinks());

  /** The deployment's server, or '' when it names none. */
  get configuredAddress(): string {
    return this.configured;
  }

  /** Whether a link to this server need not name it. */
  isDeployment(server: string): boolean {
    return server === this.configured;
  }

  /** Whether a link may be opened from this server without asking first. */
  trusts(server: string): boolean {
    return server === this.configured || server === this.chosen();
  }

  /** '' returns to the deployment's server. False when the text is not an address. */
  setAddress(text: string): boolean {
    const address = text.trim() ? serverAddress(text) : '';
    if (address === null) return false;
    this.chosen.set(address);
    // Without storage the choice still holds until the page is closed.
    this.write(ADDRESS_KEY, address);
    return true;
  }

  linkTo({ id, server }: PublishedLink): string {
    const elsewhere = server === this.configured ? '' : `&server=${server}`;
    return `${new URL('share', this.document.baseURI).href}#id=${id}${elsewhere}`;
  }

  async publish(trip: Trip): Promise<PublishedLink> {
    const server = this.address();
    const data = await encodeShareTrip(trip);
    const response = await this.send(`${server}/api/shares`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data }),
    });
    if (response.status === 413) {
      throw new ShareServerError('This trip is too large for the server.');
    }
    const body = response.status === 201 ? await json(response) : {};
    const { id, token } = body;
    if (typeof id !== 'string' || !ID.test(id) || typeof token !== 'string') {
      throw refusal(response);
    }
    const link = { id, token, server, name: trip.name, createdAt: new Date().toISOString() };
    const links = [link, ...this.storedLinks()];
    if (this.write(LINKS_KEY, JSON.stringify(links))) {
      this.links.set(links);
      return link;
    }
    // Without the token the link could never be revoked.
    try {
      await this.remove(link);
    } catch {
      // Listed for as long as the page is open, so that it can still be revoked.
      this.links.update((listed) => [link, ...listed]);
      throw new ShareServerError(
        'This browser could not save the key that revokes this link. Revoke it now, or keep it.',
      );
    }
    throw new ShareServerError(
      'This browser could not save the key that revokes the link, so no link was made.',
    );
  }

  async revoke(link: PublishedLink): Promise<void> {
    await this.remove(link);
    const links = this.storedLinks().filter(({ id }) => id !== link.id);
    this.links.set(links);
    this.write(LINKS_KEY, JSON.stringify(links));
  }

  async open(server: string, id: string): Promise<Trip> {
    const response = await this.send(`${server}/api/shares/${id}`);
    if (response.status === 404) {
      throw new ShareServerError('This link was revoked, or the server does not have the trip.');
    }
    const { data } = response.ok ? await json(response) : { data: undefined };
    if (typeof data !== 'string') throw refusal(response);
    return decodeShareTrip(data);
  }

  private async remove({ server, id, token }: PublishedLink): Promise<void> {
    const response = await this.send(`${server}/api/shares/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    // Already gone counts as revoked.
    if (response.status !== 204 && response.status !== 404) throw refusal(response);
  }

  private async send(url: string, init?: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ShareServerError('The share server could not be reached. Check its address.');
    }
  }

  private storedLinks(): readonly PublishedLink[] {
    try {
      const value: unknown = JSON.parse(this.read(LINKS_KEY) ?? '[]');
      return Array.isArray(value) ? value.filter(isLink) : [];
    } catch {
      return [];
    }
  }

  private read(key: string): string | null {
    try {
      return this.document.defaultView?.localStorage.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: string): boolean {
    try {
      this.document.defaultView!.localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

function isLink(value: unknown): value is PublishedLink {
  const link = (value ?? {}) as Record<string, unknown>;
  return (
    ['id', 'token', 'server', 'name', 'createdAt'].every((key) => typeof link[key] === 'string') &&
    ID.test(link['id'] as string) &&
    serverAddress(link['server'] as string) !== null
  );
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json().catch(() => null);
  return (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
}

function refusal({ status }: Response): ShareServerError {
  if (status === 429)
    return new ShareServerError('Too many requests. Wait a minute and try again.');
  if (status === 507) return new ShareServerError('The share server is full.');
  return new ShareServerError(`The share server did not accept the request (${status}).`);
}
