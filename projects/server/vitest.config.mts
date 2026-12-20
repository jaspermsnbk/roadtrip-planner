import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../../node_modules/.vite/server', import.meta.url)),
  resolve: {
    alias: {
      '@roadtrip/core/testing': fileURLToPath(
        new URL('../core/src/testing/index.ts', import.meta.url),
      ),
      '@roadtrip/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
    },
  },
  test: { globals: true, include: ['src/**/*.spec.ts'] },
});
