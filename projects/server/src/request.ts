/** Reading a request, for every route. */
import type { Context } from 'hono';
import { ApiError } from './errors';

/** Only `application/json`, which a page elsewhere cannot send without a CORS preflight. */
export async function jsonBody(context: Context): Promise<unknown> {
  if (!/^application\/json\b/i.test(context.req.header('Content-Type') ?? '')) {
    throw new ApiError(415, 'unsupported-type', 'Send application/json.');
  }
  const text = await context.req.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, 'invalid-json', 'The body is not valid JSON.');
  }
}

/**
 * Throws unless the request comes from this server's own origin, one of `origins`, or no web page at
 * all: browsers name the page's origin on everything another site's page can send with cookies.
 */
export function requireOrigin(context: Context, origins: readonly string[]): void {
  const origin = context.req.header('Origin');
  const allowed =
    !origin ||
    origins.includes(origin) ||
    context.req.header('Sec-Fetch-Site') === 'same-origin' ||
    (URL.canParse(origin) && new URL(origin).host === context.req.header('Host'));
  if (!allowed) {
    throw new ApiError(403, 'origin-not-allowed', 'This web page may not use this server.');
  }
}

export function bearer(context: Context): string {
  const match = /^Bearer ([\w-]{1,200})$/.exec(context.req.header('Authorization') ?? '');
  if (!match) throw new ApiError(403, 'wrong-token', 'Send the token as Authorization: Bearer.');
  return match[1];
}
