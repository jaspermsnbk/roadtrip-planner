import { DOCUMENT, DestroyRef, Service, inject, signal } from '@angular/core';
import { RUNTIME_CONFIG } from '../../config/runtime-config';

const TIMEOUT_MS = 10_000;
/** Makes Angular's service worker leave a request, a page load included, to the network. */
const BYPASS = 'ngsw-bypass';

/** The signed-in user, as the server reports it. */
export interface Account {
  /** Opaque and stable: what tells one user from another. */
  readonly id: string;
  /** For display only, like `email`: either can change or be missing. */
  readonly name: string | null;
  readonly email: string | null;
}

/**
 * `unknown`: no answer yet, or no server that reports users. `anonymous`: it reports none.
 * `expired`: a request was redirected to sign-in or refused.
 */
export type SessionStatus = 'unknown' | 'anonymous' | 'signed-in' | 'expired';

export class SignInRequiredError extends Error {
  override readonly name = 'SignInRequiredError';
}

/**
 * Who is signed in to the deployment's server, behind forward auth. Only a server on the app's own
 * origin is asked: the server's CORS answers carry no credentials, so no other could know.
 */
@Service()
export class Session {
  private readonly window = inject(DOCUMENT).defaultView!;
  private readonly config = inject(RUNTIME_CONFIG);
  /** The server's base address, or '' when there is none that can know the user. */
  readonly server = this.sameOrigin(this.config.shareServerUrl) ? this.config.shareServerUrl : '';
  /** Where "Sign out" leads, or '' when the deployment names nowhere. */
  readonly signOutUrl = this.sameOrigin(this.config.signOutUrl)
    ? bypassing(this.config.signOutUrl)
    : this.config.signOutUrl;

  private readonly statusSignal = signal<SessionStatus>('unknown');
  private readonly userSignal = signal<Account | null>(null);
  readonly status = this.statusSignal.asReadonly();
  /** Set only while `status` is `signed-in`. Kept while the server cannot be reached. */
  readonly user = this.userSignal.asReadonly();
  private pending: Promise<void> | null = null;
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    if (!this.server) return;
    const document = this.window.document;
    const check = () => {
      if (document.visibilityState === 'visible') void this.refresh();
    };
    document.addEventListener('visibilitychange', check);
    this.window.addEventListener('online', check);
    this.destroyRef.onDestroy(() => {
      document.removeEventListener('visibilitychange', check);
      this.window.removeEventListener('online', check);
    });
    void this.refresh();
    this.keepSettings();
  }

  /** Asks the server again. Never rejects: without an answer, what was known stays. */
  refresh(): Promise<void> {
    if (!this.server) return Promise.resolve();
    this.pending ??= this.ask().finally(() => (this.pending = null));
    return this.pending;
  }

  /**
   * A request to the server as the signed-in user; `path` starts with `/`. Rejects with
   * `SignInRequiredError`, and sets `status` to `expired`, when the proxy wants a sign-in. Rejects
   * as `fetch` does when the server cannot be reached. The server's own errors are returned.
   */
  async fetch(path: string, init?: RequestInit): Promise<Response> {
    if (!this.server) throw new Error('No server can know who is signed in.');
    const response = await this.window.fetch(`${this.server}${path}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...init,
      cache: 'no-store',
      credentials: 'same-origin',
      // A sign-in page is on another origin, so following it would only look like being offline.
      redirect: 'manual',
    });
    if (await wantsSignIn(response)) {
      this.set('expired', null);
      throw new SignInRequiredError('Sign in again to use the server.');
    }
    return response;
  }

  /** A full page load from the network, which the proxy can answer with its sign-in page. */
  signIn(): void {
    this.window.location.assign(bypassing(this.window.location.href));
  }

  private async ask(): Promise<void> {
    try {
      const response = await this.fetch('/api/me');
      if (!response.ok) return;
      const { user } = (await response.json()) as { user?: unknown };
      if (user === null) this.set('anonymous', null);
      else if (isAccount(user)) this.set('signed-in', user);
    } catch {
      // Offline, not such a server, or expired, which `fetch` has recorded.
    }
  }

  /**
   * Has the service worker keep the settings files as soon as it is in charge: a first visit asked
   * for them before that. Without a copy, an ended session would leave the app with the defaults,
   * not knowing of a server to sign in to.
   */
  private keepSettings(): void {
    const worker = this.window.navigator?.serviceWorker;
    if (!worker) return;
    const keep = () => {
      const config = new URL('config.json', this.window.document.baseURI).href;
      for (const url of [config, this.config.mapStyleUrl]) {
        if (!this.sameOrigin(url)) continue;
        // The answer is for the service worker; without one, the next visit tries again.
        this.window
          .fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
          .catch(() => undefined);
      }
    };
    worker.addEventListener('controllerchange', keep);
    this.destroyRef.onDestroy(() => worker.removeEventListener('controllerchange', keep));
    if (worker.controller) keep();
  }

  private set(status: SessionStatus, user: Account | null): void {
    this.statusSignal.set(status);
    const current = this.userSignal();
    // The same answer again is no change.
    if (JSON.stringify(current) !== JSON.stringify(user)) this.userSignal.set(user);
  }

  private sameOrigin(url: string): boolean {
    return !!url && new URL(url, this.window.location.href).origin === this.window.location.origin;
  }
}

/** Removes what `signIn` added, or every later reload would need the network. */
export function dropSignInMarker(window: Window): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(BYPASS)) return;
  url.searchParams.delete(BYPASS);
  window.history.replaceState(window.history.state, '', url);
}

function bypassing(address: string): string {
  const url = new URL(address);
  url.searchParams.set(BYPASS, '');
  return url.href;
}

/** A redirect, or a refusal that is not one of the server's own, which name an error code. */
async function wantsSignIn(response: Response): Promise<boolean> {
  if (response.type === 'opaqueredirect') return true;
  if (response.status !== 401 && response.status !== 403) return false;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: { code?: unknown } } | null;
  return typeof body?.error?.code !== 'string';
}

function isAccount(value: unknown): value is Account {
  const user = (value ?? {}) as Record<string, unknown>;
  const text = (field: unknown) => field === null || typeof field === 'string';
  return (
    typeof user['id'] === 'string' && !!user['id'] && text(user['name']) && text(user['email'])
  );
}
