import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Server } from 'node:http';
import { createApp } from './app';
import { readConfig } from './config';
import { Store } from './store';
import { Upstream } from './upstream';

const config = readConfig(process.env);
const store = new Store(config.dbPath, config.maxStorageBytes, config.maxUserStorageBytes);
const app = createApp({
  config,
  store,
  upstream: new Upstream(config.userAgent),
  remoteAddress: (context) => getConnInfo(context).remote.address,
});

const server = serve(
  { fetch: app.fetch, hostname: config.host, port: config.port },
  ({ address, port }) => console.log(`Listening on http://${address}:${port}`),
) as Server;
// Time to receive a whole request, so that slow senders cannot hold connections open.
server.requestTimeout = 30_000;

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
    server.closeAllConnections();
  });
}
