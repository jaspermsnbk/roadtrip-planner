# Server (optional)

A share service, co-editing sync, a public API and a provider proxy, on Node 24 with Hono. The web app works without it.

```bash
pnpm install
pnpm build:server   # self-contained: dist/server/main.mjs and merge-worker.mjs, kept together
CORS_ORIGINS=http://localhost:4200 pnpm start:server   # http://127.0.0.1:8787
pnpm test:server
```

Data is kept in SQLite through Node's built-in `node:sqlite`, so there is no native module to build.

## Settings

All are environment variables.

| Variable              | Default                   | Meaning                                                                                                                     |
| --------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `HOST`, `PORT`        | `127.0.0.1`, `8787`       | Where to listen. Set `HOST=0.0.0.0` to accept other machines.                                                               |
| `DB_PATH`             | `data/roadtrip.sqlite`    | The database. Back it up with its `-wal` file, or while the server is stopped.                                              |
| `CORS_ORIGINS`        | none                      | Comma-separated origins of web apps that may call the server, or `*`.                                                       |
| `ROUTING_URL`         | none                      | Valhalla base URL, for the proxy and the API's itinerary and cost.                                                          |
| `GEOCODING_URL`       | none                      | Photon base URL, for the proxy.                                                                                             |
| `POI_URL`             | none                      | Overpass interpreter URL, for the proxy.                                                                                    |
| `TRUST_PROXY`         | off                       | `1` behind your own reverse proxy: rate limits then use the last `X-Forwarded-For` entry. Otherwise all clients look alike. |
| `RATE_LIMIT_READ`     | `120`                     | Reads of stored trips, per client per minute.                                                                               |
| `RATE_LIMIT_WRITE`    | `20`                      | Creating and deleting, co-editing rooms included, per client per minute.                                                    |
| `RATE_LIMIT_UPSTREAM` | `120`                     | Proxy, itinerary and cost requests, per client per minute.                                                                  |
| `MAX_BODY_BYTES`      | `1000000`                 | Largest request body.                                                                                                       |
| `MAX_STORAGE_BYTES`   | `500000000`               | Total size of stored trips; further ones are refused.                                                                       |
| `RATE_LIMIT_SYNC`     | `600`                     | Co-editing exchanges, per client per minute. Each open editor makes about 30, more while typing.                            |
| `MAX_ROOM_BYTES`      | `1000000`                 | Largest co-edited trip, as a Yjs document. The reverse proxy must accept bodies a third larger.                             |
| `MAX_API_STOPS`       | `500`                     | Most stops in an API trip. The web app itself has no limit.                                                                 |
| `MAX_API_ROUTE_KM`    | `20000`                   | Longest API trip that is routed, measured stop to stop in straight lines.                                                   |
| `MAX_ROUTING_SECONDS` | `60`                      | Longest the API spends routing one trip, waiting included; then `504`.                                                      |
| `USER_AGENT`          | `roadtrip-planner-server` | Sent upstream. Public services ask to be able to identify callers.                                                          |

A service without a URL is off. Respect the terms of any public service you point at (see the main `README.md`).

## Exposing it

- Allow about 512 MB of memory. Cached answers take up to 100 MB, and each upstream answer being read up to 30 MB.
- There are no accounts: anyone who can reach the server can store trips and use the proxy, within the limits above.
- **Stored trips, shares and co-editing rooms never expire.** They stay until deleted with their token, so anyone can fill the storage (at the default limits, one client needs under half an hour), after which nothing new is accepted. There is no administration tool: delete rows from the `items` and `rooms` tables with `sqlite3` while the server is stopped, or remove the database. Limit who can reach the server if that matters.
- The proxy refuses POSTs from web pages whose origin is not in `CORS_ORIGINS`. Its GET requests, and programs that are not browsers, are limited only by the rate limits.
- Run one process per database: the storage total, rate limits and cache are held in memory.
- Behind a reverse proxy that serves the app and the server from one origin over plain HTTP, pass the `Host` header through unchanged or set `CORS_ORIGINS` to the app's address: browsers send `Sec-Fetch-Site` only over HTTPS (and to `localhost`), so the proxy's POSTs are otherwise refused with `403`.
- Serve it over HTTPS through a reverse proxy, and set `TRUST_PROXY=1` there. A web app served over HTTPS cannot call a plain-HTTP server on another machine.
- `CORS_ORIGINS` controls which web pages may read answers in a browser. It is not access control.
- Stored trips are not encrypted: whoever runs the server can read them.

## Using it from the web app

- **Share links.** Under Share → "Share server (optional)", enter the server's address, or set `shareServerUrl` in the app's `config.json`. The app's origin must be in `CORS_ORIGINS`. The key that revokes a link is kept in the browser that made it; clearing site data loses it.
- **Proxy.** In `config.json`, set `routingUrl` to `<server>/proxy/routing`, `geocodingUrl` to `<server>/proxy/geocoding` and `poiUrl` to `<server>/proxy/poi`.

## Co-editing

A room holds one trip as a Yjs document. Creating it returns `id`, `key` and `owner`, once; only hashes of the two secrets are kept. The app's invite link carries `id` and `key` in its fragment.

| Request                    | Answer                                                                     |
| -------------------------- | -------------------------------------------------------------------------- |
| `POST /api/rooms`          | Body `{ name, update }` with the whole document. `201 { id, key, owner }`. |
| `POST /api/rooms/:id/sync` | With the key. Body `{ name, sv, update?, revision? }`. `200` or `204`.     |
| `DELETE /api/rooms/:id`    | With the owner token. Ends the room: `204`.                                |

`sv` is the sender's state vector and `update` what the server may lack, both base64. The answer is `{ revision, sv, update, activity }`: what the sender lacks, what the server now has, and the last 50 changes. `204` means the sender's `revision` is current. Clients ask every 2 seconds (15 in a hidden tab).

- Both secrets go in `Authorization: Bearer`, never in an address. A wrong key is answered like a missing room (`404`). Do not have a proxy log request headers or bodies.
- A change is kept only if the document is still a valid trip with the same id, within the limits of core's `parseTrip` and `MAX_ROOM_BYTES`; otherwise `422` or `413`. `409` means it builds on changes the server does not have.
- `Y.applyUpdate` cannot be interrupted and can take quadratic time, so each update is examined first. Only maps under the trip's three root types are accepted, with at most 10,000 Yjs clients (one per editing session that changed something), 100,000 structs (about two per edit), and a bounded number of merge steps for concurrent writes. An update is also tried in a worker thread first, and refused if that takes over 3 seconds. Anything else is `422`. A room that reaches a limit takes no more changes: export the trip, import it and share the new one.
- The key holder can do anything an editor can, including removing every stop. There is no history to restore from: back up the database, or export the trip.
- The name shown beside a change is whatever the editor typed. The description of the change is made by the server.

## API

Bodies are JSON. Errors are `{ "error": { "code", "message" } }`; a 429 or 503 may carry `Retry-After`. Ids are 128 random bits, and whoever has one can read that item. Creating returns a `token` once; deleting needs it as `Authorization: Bearer <token>`. `GET /health` answers `{ "ok": true }`.

### Share service

| Request                  | Answer                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| `POST /api/shares`       | Body `{ "data": "<share text>" }`, the part of a share link after `#`. `201 { id, token }`. |
| `GET /api/shares/:id`    | `{ "data" }`, or 404 once revoked.                                                          |
| `DELETE /api/shares/:id` | Revokes: `204`.                                                                             |

### Trips

| Request                           | Answer                                              |
| --------------------------------- | --------------------------------------------------- |
| `POST /api/v1/trips`              | Creates a trip: `201 { id, token, trip }`.          |
| `GET /api/v1/trips/:id`           | `{ trip }`.                                         |
| `GET /api/v1/trips/:id/itinerary` | `{ distanceMeters, durationSeconds, stops, days }`. |
| `GET /api/v1/trips/:id/cost`      | Cost estimate, by day.                              |
| `DELETE /api/v1/trips/:id`        | `204`.                                              |

A new trip needs only its stops' names and locations. `name`, `settings` (any of the fields below) and, per stop, `overnight`, `note`, `visitMinutes`, `links` and `costs` are optional. Unknown fields are dropped.

```bash
curl --max-time 30 -H 'Content-Type: application/json' http://127.0.0.1:8787/api/v1/trips -d '{
  "name": "Rockies",
  "settings": { "travelers": 2, "maxDriveMinutesPerDay": 300, "departureDate": "2027-05-01" },
  "stops": [
    { "name": "Denver", "location": { "lng": -104.99, "lat": 39.74 } },
    { "name": "Moab", "location": { "lng": -109.55, "lat": 38.57 },
      "overnight": true, "costs": [{ "category": "lodging", "amount": 140 }] }
  ]
}'
```

- Settings and their defaults are `TripSettings` in `projects/core/src/model/trip.ts`; cost categories are `lodging`, `activity`, `food`, `parking` and `other`.
- Distances are meters and durations seconds. Day times are minutes after 00:00 of the first day. `days` is `Schedule.days` from core (`schedule/schedule.ts`), and is empty with fewer than two stops.
- A router with a very low location limit (`service_limits.auto.max_locations`) needs many requests per trip. One trip may use 100, so large trips are then refused (`422`, `route-too-large`).
- A client that disconnects stops the routing done for it.
- Itinerary and cost are computed on request and need `ROUTING_URL` (`503` without it). `422` means no route, a schedule of more than about 365 days, a trip over `MAX_API_ROUTE_KM`, or a route too large to hold.
- An API trip holds at most 2000 costs across its stops, and `MAX_API_STOPS` stops.
- The cost answer is core's `CostEstimate` plus `currency`: `fuel`, `tolls`, `entered`, `total`, `perTraveler`, `periods` (one per day) and the sources of the estimates. Fuel and tolls are estimates, and `null` where none exists (see the main `README.md`).

## Proxy

Forwards only what the planner sends: `POST /proxy/routing/route` and `/sources_to_targets` (cars, kilometers), `GET /proxy/geocoding/api` and `/reverse`, and `POST /proxy/poi` with a query of the planner's own shape. Requests are rebuilt from checked values and go to the configured address only, without following redirects. Good answers are cached in memory for an hour, and few requests run upstream at once.
