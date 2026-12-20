// Bundles the server, its dependencies included, into one file that runs with plain Node.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

await build({
  entryPoints: [path('src/main.ts')],
  outfile: process.argv[2] ?? path('../../dist/server/main.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  tsconfig: path('tsconfig.json'),
  logLevel: 'warning',
});
