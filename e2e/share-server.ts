import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Builds and starts the real server on a throwaway database. It takes any free port, or with
 * `E2E_SERVER_PORT` set, that port plus `offset`.
 */
export async function startShareServer(
  webOrigin: string,
  offset: number,
  env: Record<string, string> = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'roadtrip-e2e-'));
  const bundle = join(directory, 'server.mjs');
  execFileSync(process.execPath, [resolve('projects/server/build.mjs'), bundle], {
    timeout: 60_000,
  });
  const base = Number(process.env['E2E_SERVER_PORT'] ?? 0);
  const server = spawn(process.execPath, [bundle], {
    env: {
      PORT: String(base && base + offset),
      DB_PATH: join(directory, 'db.sqlite'),
      CORS_ORIGINS: webOrigin,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const address = await new Promise<string>((done, fail) => {
    const timer = setTimeout(() => fail(new Error('The server did not start')), 20_000);
    server.once('exit', (code) => fail(new Error(`The server exited with ${code}`)));
    server.stdout.on('data', (data: Buffer) => {
      const port = /:(\d+)\s*$/.exec(String(data))?.[1];
      if (!port) return;
      clearTimeout(timer);
      // The fixtures let only `localhost` through.
      done(`http://localhost:${port}`);
    });
  });
  return {
    address,
    stop: () => {
      server.kill();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
