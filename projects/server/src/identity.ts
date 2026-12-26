/**
 * Who is signed in, as told by an authenticating reverse proxy (forward auth). The server does no
 * sign-in: it believes these headers, so only the proxy may be able to set them.
 */
import { ApiError } from './errors';

import { createHash } from 'node:crypto';

/** An opaque, stable stand-in for a user's id: its SHA-256. */
export function publicId(id: string): string {
  return createHash('sha256').update(id).digest('base64url');
}

/** Names of the headers to read. An empty name is not read; without `sub` nothing is. */
export interface AuthHeaders {
  readonly sub: string;
  readonly name: string;
  readonly email: string;
}

export interface User {
  /** The proxy's stable id for this person: the only thing to key stored data on. */
  readonly id: string;
  /** For display only: it can change, and two people can share it. */
  readonly name: string | null;
  /** For display only, like `name`. */
  readonly email: string | null;
}

/**
 * Printable ASCII, without the comma that joins a repeated header: such a value could be a client's
 * forged header next to the proxy's. OpenID Connect limits a subject to 255 characters.
 */
const ID = /^[ -+\--~]{1,255}$/;
const MAX_TEXT = 320;

/** The caller, or null when identity is off, or no single usable id arrived. Never truncates. */
export function readUser(headers: Headers, names: AuthHeaders): User | null {
  if (!names.sub) return null;
  const id = headers.get(names.sub);
  if (!id || !ID.test(id)) return null;
  const email = text(headers, names.email);
  return { id, name: text(headers, names.name), email: email?.includes(',') ? null : email };
}

/** `readUser`, for routes that are only for someone signed in. */
export function requireUser(headers: Headers, names: AuthHeaders): User {
  const user = readUser(headers, names);
  if (!user) throw new ApiError(401, 'signed-out', 'Sign in to use your account.');
  return user;
}

function text(headers: Headers, header: string): string | null {
  const value = header ? headers.get(header) : null;
  if (!value) return null;
  const decoded = utf8(value);
  return decoded.length <= MAX_TEXT ? decoded : null;
}

/** Node reads header bytes as Latin-1; proxies that send other letters send UTF-8. */
function utf8(value: string): string {
  try {
    const bytes = Uint8Array.from(value, (character) => character.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return value;
  }
}
