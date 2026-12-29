// Bundles the server, its dependencies included, into files that run with plain Node: the server
// itself and, beside it, the worker it starts and the backup command.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

const main = process.argv[2] ?? path('../../dist/server/main.mjs');
for (const [entry, outfile] of [
  ['src/main.ts', main],
  ['src/merge-worker.mjs', join(dirname(main), 'merge-worker.mjs')],
  ['src/backup.mjs', join(dirname(main), 'backup.mjs')],
]) {
  await build({
    entryPoints: [path(entry)],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    tsconfig: path('tsconfig.json'),
    logLevel: 'warning',
  });
}
