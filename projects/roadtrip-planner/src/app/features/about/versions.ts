import { DOCUMENT, Service, inject, signal } from '@angular/core';
import { RUNTIME_CONFIG } from '../../config/runtime-config';

const TIMEOUT_MS = 5_000;

/** What a service said about itself: its build, or that it could not be asked. */
export type ServiceVersion = { readonly name: string; readonly version: string | null };

/**
 * The builds deployed right now: the web app (`version.json`, written when its image is built) and,
 * when the deployment has one, the server (`GET /health`). Builds outside an image say `dev`.
 */
@Service()
export class Versions {
  private readonly document = inject(DOCUMENT);
  private readonly config = inject(RUNTIME_CONFIG);
  private readonly webSignal = signal<string | null>(null);
  private readonly listSignal = signal<readonly ServiceVersion[]>([]);
  /** The web app's build, once known; null while loading or when it could not be read. */
  readonly web = this.webSignal.asReadonly();
  readonly services = this.listSignal.asReadonly();

  constructor() {
    void this.refresh();
  }

  /** Asks every service again. Never rejects. */
  async refresh(): Promise<void> {
    const [web, server] = await Promise.all([
      this.read(new URL('version.json', this.document.baseURI).href),
      this.config.shareServerUrl ? this.read(`${this.config.shareServerUrl}/health`) : undefined,
    ]);
    this.webSignal.set(web);
    this.listSignal.set([
      { name: 'Web app', version: web },
      ...(server === undefined ? [] : [{ name: 'Server', version: server }]),
    ]);
  }

  private async read(url: string): Promise<string | null> {
    try {
      const response = await fetch(url, {
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const { version } = (await response.json()) as { version?: unknown };
      return typeof version === 'string' && version ? version : null;
    } catch {
      return null;
    }
  }
}
