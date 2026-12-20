export type ProviderErrorCode =
  | 'aborted'
  | 'bad-request'
  | 'invalid-response'
  | 'network'
  | 'not-configured'
  | 'not-found'
  | 'rate-limited'
  | 'timeout'
  | 'unavailable';

/** The only error providers should reject with. */
export class ProviderError extends Error {
  override readonly name = 'ProviderError';

  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    options?: { cause?: unknown; retryAfterSeconds?: number },
  ) {
    super(message, { cause: options?.cause });
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }

  readonly retryAfterSeconds?: number;
}
