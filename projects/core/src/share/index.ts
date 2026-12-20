/**
 * The share-link codec: a trip as compressed, base64url text, short enough to put in a URL
 * fragment. The text is `<version>.<data>`, where data is the raw-deflated trip JSON. It holds only
 * the fields of `Trip`: derived data (route, days, totals) is never included.
 */
import type { Trip } from '../model';
import { TripDataError, parseTrip } from '../trip-file';

/** Version of the encoding; the trip inside has its own `schemaVersion`. */
export const SHARE_VERSION = 1;
/**
 * Largest trip JSON a link may hold, so that a small link cannot expand without bound. Well below
 * the backup file limit: a link is opened by someone who did not make it, often on a phone, and
 * real trips are far smaller.
 */
export const MAX_SHARE_BYTES = 2 * 1024 * 1024;
/** Longer text cannot be a trip within `MAX_SHARE_BYTES`, even if it did not compress. */
export const MAX_SHARE_LENGTH = Math.ceil((MAX_SHARE_BYTES * 4) / 3) + 10_000;

const FORMAT = 'deflate-raw';
/** Deflate expands at most about 1000 times, which bounds the output of one chunk. */
const CHUNK_BYTES = 1024;
const DAMAGED = 'This link is incomplete or damaged.';
const TOO_LARGE =
  'This trip is too large for a link (the limit is 2 MB). Export a backup instead.';

/** Throws `TripDataError` for a trip that `decodeShareTrip` would not accept. */
export async function encodeShareTrip(trip: Trip): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(parseTrip(trip)));
  if (json.length > MAX_SHARE_BYTES) throw new TripDataError(TOO_LARGE);
  const compressed = await pipe(json, new CompressionStream(FORMAT), Infinity);
  return `${SHARE_VERSION}.${toBase64Url(compressed)}`;
}

/** Reads untrusted share text. Throws `TripDataError` with a message fit to show the user. */
export async function decodeShareTrip(text: string): Promise<Trip> {
  if (text.length > MAX_SHARE_LENGTH) throw new TripDataError(TOO_LARGE);
  const match = /^(\d+)\.([\w-]+)$/.exec(text);
  if (!match) throw new TripDataError(DAMAGED);
  if (Number(match[1]) !== SHARE_VERSION) {
    throw new TripDataError(
      'This link version is not supported. It may come from a newer version of this app.',
    );
  }
  let value: unknown;
  try {
    const stream = new DecompressionStream(FORMAT);
    const bytes = await pipe(fromBase64Url(match[2]), stream, MAX_SHARE_BYTES);
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof TripDataError) throw error;
    throw new TripDataError(DAMAGED);
  }
  try {
    return parseTrip(value);
  } catch (error) {
    if (!(error instanceof TripDataError)) throw error;
    throw new TripDataError(`This link does not hold a valid trip: ${error.message}.`);
  }
}

/**
 * Runs bytes through a (de)compression stream, stopping once the output passes `limit`. Input goes
 * in small chunks because a stream may expand a whole chunk before anyone reads it.
 */
async function pipe(
  input: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = stream.writable.getWriter();
  const write = async () => {
    for (let at = 0; at < input.length; at += CHUNK_BYTES) {
      await writer.write(input.subarray(at, at + CHUNK_BYTES));
    }
    await writer.close();
  };
  // Failures also reach the reading side, which reports them.
  write().catch(() => undefined);

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      reader.cancel().catch(() => undefined);
      throw new TripDataError(TOO_LARGE);
    }
    chunks.push(value);
  }
  const output = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    output.set(chunk, at);
    at += chunk.length;
  }
  return output;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  // In slices, since a long argument list overflows the stack.
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
