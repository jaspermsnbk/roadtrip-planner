/**
 * Which trips of this browser are saved to whose account, kept in `localStorage` so that every tab
 * agrees. No trip content is stored here.
 */

/** One trip saved to one user's account. */
export interface TripLink {
  /** `Account.id` of whose account. Nothing is ever sent for anyone else. */
  readonly user: string;
  /** The server's revision when last in step; null until the account has the trip. */
  readonly revision: string | null;
  /** `contentHash` of the trip when last in step: differing from it means changes to send. */
  readonly base: string | null;
  /** The trip's `updatedAt` when last in step, to tell changes to a trip that is not open. */
  readonly at: string | null;
  /** `contentHash` of what was last sent, to know it again if the answer was lost. */
  readonly sent: string | null;
}

/** Something the user has to be told, kept until dismissed. */
export interface AccountNotice {
  readonly id: string;
  readonly user: string;
  readonly text: string;
}

export interface AccountState {
  readonly links: Readonly<Record<string, TripLink>>;
  readonly notices: readonly AccountNotice[];
  /** Local trips whose upload the user declined, by trip id: the `Account.id` they declined it for. */
  readonly declined: Readonly<Record<string, string>>;
  /**
   * Trips the user removed from this device only, by trip id: the `Account.id` of whose account
   * still holds them. They are not brought back until the user adds them again.
   */
  readonly off: Readonly<Record<string, string>>;
}

/** A failed action on the account, with a message fit to show the user. */
export class AccountError extends Error {
  override readonly name = 'AccountError';
}

export const ACCOUNT_KEY = 'roadtrip:account';
const EMPTY: AccountState = { links: {}, notices: [], declined: {}, off: {} };

export function readAccountState(window: Window): AccountState {
  try {
    const value = JSON.parse(window.localStorage.getItem(ACCOUNT_KEY) ?? 'null') as Partial<
      Record<keyof AccountState, unknown>
    > | null;
    const text = (field: unknown) => field === null || typeof field === 'string';
    const links = Object.entries((value?.links ?? {}) as Record<string, TripLink>).filter(
      ([, link]) =>
        typeof link?.user === 'string' &&
        [link.revision, link.base, link.at, link.sent].every(text),
    );
    const notices = Array.isArray(value?.notices) ? (value.notices as AccountNotice[]) : [];
    const users = (field: unknown) =>
      Object.fromEntries(
        Object.entries(field && typeof field === 'object' ? field : {}).filter(
          ([, user]) => typeof user === 'string',
        ),
      ) as Record<string, string>;
    return {
      declined: users(value?.declined),
      off: users(value?.off),
      links: Object.fromEntries(links),
      notices: notices.filter((notice) =>
        [notice?.id, notice?.user, notice?.text].every((field) => typeof field === 'string'),
      ),
    };
  } catch {
    return EMPTY;
  }
}

/** False if the browser would not keep it. */
export function writeAccountState(window: Window, state: AccountState): boolean {
  try {
    window.localStorage.setItem(ACCOUNT_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/**
 * A 53-bit fingerprint (cyrb53) to tell versions of a trip apart. Not `crypto.subtle`, which a
 * self-hosted app served over plain HTTP does not have.
 */
export function contentHash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}.${text.length}`;
}
