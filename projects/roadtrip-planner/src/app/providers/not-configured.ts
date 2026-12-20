import { ProviderError } from '@roadtrip/core';

/** Stand-in until a real adapter exists: every method rejects with `not-configured`. */
export function notConfigured<T extends object>(name: string, methods: readonly (keyof T)[]): T {
  const fail = () =>
    Promise.reject(new ProviderError('not-configured', `${name} provider is not configured`));
  return Object.fromEntries(methods.map((method) => [method, fail])) as T;
}
