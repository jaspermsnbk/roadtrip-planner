# Server (optional)

A share service, co-editing sync, account trips, a public API and a provider proxy, on Node 24 with Hono. The web app works without it.

```bash
pnpm install
pnpm build:server   # self-contained: dist/server/main.mjs and merge-worker.mjs, kept together
CORS_ORIGINS=http://localhost:4200 pnpm start:server   # http://127.0.0.1:8787
pnpm test:server
```

Data is kept in SQLite through Node's built-in `node:sqlite`, so there is no native module to build.

## Settings

All are environment variables.

| Variable                 | Default                   | Meaning                                                                                                                     |
| ------------------------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `HOST`, `PORT`           | `127.0.0.1`, `8787`       | Where to listen. Set `HOST=0.0.0.0` to accept other machines.                                                               |
| `DB_PATH`                | `data/roadtrip.sqlite`    | The database. Back it up with its `-wal` file, or while the server is stopped.                                              |
| `CORS_ORIGINS`           | none                      | Comma-separated origins of web apps that may call the server, or `*`.                                                       |
| `ROUTING_URL`            | none                      | Valhalla base URL, for the proxy and the API's itinerary and cost.                                                          |
| `GEOCODING_URL`          | none                      | Photon base URL, for the proxy.                                                                                             |
| `POI_URL`                | none                      | Overpass interpreter URL, for the proxy.                                                                                    |
| `TRUST_PROXY`            | off                       | `1` behind your own reverse proxy: rate limits then use the last `X-Forwarded-For` entry. Otherwise all clients look alike. |
| `RATE_LIMIT_READ`        | `120`                     | Reads of stored trips and `/api/me`, per client per minute.                                                                 |
| `RATE_LIMIT_WRITE`       | `20`                      | Creating and deleting, co-editing rooms included, per client per minute.                                                    |
| `RATE_LIMIT_UPSTREAM`    | `120`                     | Proxy, itinerary and cost requests, per client per minute.                                                                  |
| `MAX_BODY_BYTES`         | `1000000`                 | Largest request body.                                                                                                       |
| `MAX_STORAGE_BYTES`      | `500000000`               | Total size of stored trips; further ones are refused.                                                                       |
| `MAX_USER_STORAGE_BYTES` | `10000000`                | Most one signed-in user's account trips may take, within `MAX_STORAGE_BYTES`.                                               |
| `RATE_LIMIT_SYNC`        | `600`                     | Co-editing exchanges, per client per minute. Each open editor makes about 30, more while typing.                            |
| `MAX_ROOM_BYTES`         | `1000000`                 | Largest co-edited trip, as a Yjs document. The reverse proxy must accept bodies a third larger.                             |
| `MAX_API_STOPS`          | `500`                     | Most stops in an API trip. The web app itself has no limit.                                                                 |
| `MAX_API_ROUTE_KM`       | `20000`                   | Longest API trip that is routed, measured stop to stop in straight lines.                                                   |
| `MAX_ROUTING_SECONDS`    | `60`                      | Longest the API spends routing one trip, waiting included; then `504`.                                                      |
| `USER_AGENT`             | `roadtrip-planner-server` | Sent upstream. Public services ask to be able to identify callers.                                                          |
| `AUTH_HEADER_SUB`        | none (off)                | Header in which your authenticating proxy sends the stable user id. Read [Signed-in user](#signed-in-user) first.           |
| `AUTH_HEADER_NAME`       | none                      | Header with the display name. Read only with `AUTH_HEADER_SUB`.                                                             |
| `AUTH_HEADER_EMAIL`      | none                      | Header with the email address, for display. Read only with `AUTH_HEADER_SUB`.                                               |

A service without a URL is off. Respect the terms of any public service you point at (see the main `README.md`).

## Exposing it

- Allow about 512 MB of memory. Cached answers take up to 100 MB, and each upstream answer being read up to 30 MB.
- The server does no sign-in (see [Signed-in user](#signed-in-user)): apart from [account trips](#account-trips), anyone who can reach the server can store trips and use the proxy, within the limits above.
- **Stored trips, shares and co-editing rooms never expire.** They stay until deleted with their token, so anyone can fill the storage (at the default limits, one client needs under half an hour), after which nothing new is accepted. There is no administration tool: delete rows from the `items`, `rooms`, `account_trips` and `account_vehicles` tables with `sqlite3` while the server is stopped, or remove the database. Limit who can reach the server if that matters.
- The proxy refuses POSTs from web pages whose origin is not in `CORS_ORIGINS`. Its GET requests, and programs that are not browsers, are limited only by the rate limits.
- Run one process per database: the storage total, rate limits and cache are held in memory.
- Behind a reverse proxy that serves the app and the server from one origin over plain HTTP, pass the `Host` header through unchanged or set `CORS_ORIGINS` to the app's address: browsers send `Sec-Fetch-Site` only over HTTPS (and to `localhost`), so the proxy's POSTs, account `PUT`s and `DELETE`s, and signed-in creation of shares, API trips and rooms are otherwise refused with `403`.
- Serve it over HTTPS through a reverse proxy, and set `TRUST_PROXY=1` there. A web app served over HTTPS cannot call a plain-HTTP server on another machine.
- `CORS_ORIGINS` controls which web pages may read answers in a browser. It is not access control.
- Stored trips are not encrypted: whoever runs the server can read them.

## Signed-in user

Behind a reverse proxy that signs people in (forward auth), the server can read who they are from the proxy's headers. It does no sign-in of its own, and it is off until `AUTH_HEADER_SUB` is set: identity headers are otherwise ignored. Only the [account trips](#account-trips) routes require a user. Shares, API trips and co-editing rooms made while signed in record the user's id; their tokens and keys work as before, for anyone who has them. A signed-in request from a web page of another origin (not this server's, nor listed in `CORS_ORIGINS`; `*` does not count) cannot create them (`403`).

| Request       | Answer                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| `GET /api/me` | `{ "user": { "id", "name", "email" } }`; `{ "user": null }` when the setting is off or no usable id arrives. |

`id` is the SHA-256 of the proxy's user id, as base64url: the same for one person from visit to visit, so that the app can tell users apart, without sending the id itself. `name` and `email` are each a string or `null`.

- The user id must be one that never changes and is never given to anyone else. Do not use a header holding an email, name or user name.
- There is no user if the id is over 255 characters, is not printable ASCII, or holds a comma (which is also how a repeated header arrives). A repeated email is dropped; a repeated name cannot be told from a name with a comma, and is shown joined.

**The setting is safe only if both of these hold.** Anyone who breaks either can be any user.

1. Nothing but the proxy can reach the server: publish no port of it, or of anything that forwards to it (the web container of `deploy/compose.yaml` does), and trust every container and pod that shares a network with the web app or the server: any of them can forge `Remote-Sub`.
2. The proxy removes or overwrites any copy of these headers that the client sent, on every route to the server, also when it has no value of its own and on paths it lets through without sign-in. Traefik's `forwardAuth` does this for the headers in `authResponseHeaders`. Caddy's `copy_headers` did not from 2.10.0 to 2.11.1 ([CVE-2026-30851](https://github.com/caddyserver/caddy/security/advisories/GHSA-7r4p-vjf4-gxv4)): use 2.11.2 or later. With nginx, set each header with `proxy_set_header` from `auth_request_set`.

### Trying it locally

`deploy/compose.fake-auth.yaml` puts a fake proxy in front of the app, so that sign-in and account trips can be tried without a real one. It lets anyone be any user: use it on your own machine only.

    docker compose -f deploy/compose.yaml -f deploy/compose.fake-auth.yaml up --build auth

Open http://localhost:8080, and switch user or end the session at http://localhost:8082.

### tinyauth

Checked against the source of [tinyauth](https://github.com/tinyauthapp/tinyauth) 5.2.0 (`internal/controller/proxy_controller.go`); not run against a live instance.

| Login type                                          | `Remote-Sub`                                         | `Remote-User`, `Remote-Name`, `Remote-Email` |
| --------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------- |
| OAuth and OpenID Connect providers                  | The provider's `sub` (GitHub: the user's numeric id) | Sent                                         |
| Local users (with or without TOTP), LDAP, Tailscale | **Not sent**                                         | Sent                                         |

**tinyauth has no stable id for local, LDAP or Tailscale logins**, so with `AUTH_HEADER_SUB=Remote-Sub` those people can use the app but are not signed in as far as this server is concerned (`user: null`). Do not work around it with `Remote-User`: a user name can be renamed, or reused for someone else.

- Use one OAuth provider. A `sub` is unique only within its provider, tinyauth does not say which provider it came from, and changing provider changes everyone's id.
- A provider whose user info has no text `sub` claim gives no user.
- tinyauth removes non-ASCII characters from `Remote-Sub`, names and email addresses. OpenID Connect subjects are ASCII; from a provider that sends others, the id is altered, and two ids could become one.
- **Limit who can sign in.** Without a whitelist, anyone with an account at the provider (with Google, any Google account) can sign in. Set `TINYAUTH_OAUTH_WHITELIST` to the email addresses you allow, or `TINYAUTH_OAUTH_PROVIDERS_<NAME>_WHITELIST` for one provider.

With Traefik, in Compose (set up the provider as in tinyauth's guides; keep the rest of your Traefik configuration):

```yaml
services:
  tinyauth:
    image: ghcr.io/tinyauthapp/tinyauth:v5
    environment:
      TINYAUTH_APPURL: https://auth.example.com
      # TINYAUTH_OAUTH_PROVIDERS_<NAME>_CLIENTID and so on: your one provider.
      # Who may sign in. Without it, any account at the provider may.
      TINYAUTH_OAUTH_WHITELIST: you@example.com,friend@example.com
    labels:
      traefik.enable: true
      traefik.http.routers.tinyauth.rule: Host(`auth.example.com`)
      traefik.http.middlewares.tinyauth.forwardauth.address: http://tinyauth:3000/api/auth/traefik
      traefik.http.middlewares.tinyauth.forwardauth.authResponseHeaders: Remote-Sub,Remote-Name,Remote-Email
  web:
    labels:
      traefik.enable: true
      traefik.http.routers.roadtrip.rule: Host(`trips.example.com`)
      traefik.http.routers.roadtrip.middlewares: tinyauth
  server:
    environment:
      AUTH_HEADER_SUB: Remote-Sub
      AUTH_HEADER_NAME: Remote-Name
      AUTH_HEADER_EMAIL: Remote-Email
```

Also remove the `ports` of `web` (in an override file, `ports: !reset []`), and serve the app over HTTPS. With only OAuth logins, forward auth also stops programs that are not browsers from using the public API; tinyauth accepts HTTP Basic auth from local and LDAP users, so with those configured, programs can get through. Behind Traefik the server's rate limits may see all visitors as one client: see [Opening it to others](../../README.md#opening-it-to-others).

## Account trips

Trips a signed-in user keeps on the server, to open on another device. Each user sees only their own: the same trip id under two users is two trips.

| Request                         | Answer                                                                                                                                                                                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/account/trips`        | `{ trips: [{ id, name, createdAt, updatedAt, stopCount, revision }], usedBytes, maxBytes }`, last changed first. `maxBytes` is `MAX_USER_STORAGE_BYTES`.                                              |
| `GET /api/account/export`       | All your trips as one file that the web app imports: `{ format: "roadtrip-planner/trips", version: 1, exportedAt, trips }`.                                                                           |
| `DELETE /api/account`           | `204`. Deletes your trips and removes your id from your shares, API trips and co-editing rooms, which keep working with their tokens and keys. All or nothing. The login at the proxy is not touched. |
| `GET /api/account/trips/:id`    | `{ trip, revision }`.                                                                                                                                                                                 |
| `PUT /api/account/trips/:id`    | Body `{ trip, revision }`. `201 { revision }` when new to the account, otherwise `200`.                                                                                                               |
| `DELETE /api/account/trips/:id` | `204`. With `?revision=`, only if that is still the revision.                                                                                                                                         |

- Vehicles have their own routes, with the same identity, origin, `X-Roadtrip-User`, revision and rate limit rules. Only that user ever sees them. They are not part of trips, shares, rooms or `GET /api/account/export`: that file is the trips file format, which has no place for vehicles, so vehicles are not in the data download.

  | Request                            | Answer                                                                                                    |
  | ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
  | `GET /api/account/vehicles`        | `{ vehicles: [{ id, vehicle, revision }], usedBytes, maxBytes }`. Entries are returned as stored.         |
  | `PUT /api/account/vehicles/:id`    | Body `{ vehicle, revision }`, `vehicle` as core's `parseVehicle` accepts it. `201 { revision }` or `200`. |
  | `DELETE /api/account/vehicles/:id` | `204`. With `?revision=`, only if that is still the revision.                                             |

  Vehicles count towards `MAX_USER_STORAGE_BYTES` and `MAX_STORAGE_BYTES` together with trips (`usedBytes` of both lists), and `DELETE /api/account` removes them. An entry saved by a newer version that this one cannot read stays as it is and is listed; it is never rewritten by this version's validation.

- `X-Roadtrip-User`, optional, is the `user.id` of `/api/me` that a request is meant for. Someone else signed in gives `409` (`user-changed`) and nothing is read or changed. The app always sends it.
- `trip` is a whole trip as core's `parseTrip` accepts it, with the same `id` as the address. Unknown fields are dropped.
- `revision` is opaque text that changes with each change. Send `null`, or leave it out, for a trip new to the account; otherwise the one you last received.
- `409` (`stale-revision`): the trip changed elsewhere, or is already there and no revision was sent. Nothing is written. Sending exactly what is stored is not a conflict: it answers `200` with the current revision.
- `401` (`signed-out`): no user. `403` (`origin-not-allowed`): a web page of another origin, as above. `404`: no such trip of yours, also for a `PUT` with a revision (deleted elsewhere).
- `400` (`invalid-trip` or `invalid-request`), `413` (over `MAX_BODY_BYTES`), `415` (not JSON), `429` (account writes, `DELETE /api/account` included, have their own allowance of `RATE_LIMIT_WRITE` a minute, apart from other writes; the export counts as a read), `507` (`account-full` for `MAX_USER_STORAGE_BYTES`, `storage-full` for the whole server).
- The export is refused (`400`) over 50 MB, which `MAX_USER_STORAGE_BYTES` above that would allow.
- Sign-in cookies are not accepted across origins (no `Access-Control-Allow-Credentials`), so serve the app and server from one origin.
- A server from before account trips cannot create shares, API trips or rooms in a database a newer one has opened. Back up `DB_PATH` before upgrading if you may go back.

## Using it from the web app

- **Share links.** Under Share → "Share server (optional)", enter the server's address, or set `shareServerUrl` in the app's `config.json`. The app's origin must be in `CORS_ORIGINS`. The key that revokes a link is kept in the browser that made it; clearing site data loses it.
- **Proxy.** In `config.json`, set `routingUrl` to `<server>/proxy/routing`, `geocodingUrl` to `<server>/proxy/geocoding` and `poiUrl` to `<server>/proxy/poi`.

### In the web app

The app asks `GET /api/me` of the server in `shareServerUrl` (`config.json`) to know who is signed in. **The app and the server must share an origin** (as with `server` beside the app in `deploy/`): the server's CORS answers carry no credentials, so a server elsewhere cannot know the user, and the app does not ask it. A server the user chooses in the app is not asked either.

- Signed-in users can save chosen vehicles to their account in the vehicle panel. A signed-in browser brings in all of the account's vehicles by itself, and with no vehicle chosen yet selects the one with the longest range. Only linked vehicles are uploaded, and vehicles never travel in trip files, share links or co-editing.
- Signed-in users have every trip they make saved to their account, and the account's trips are brought to each device they open the app on. Trips already in the browser at first sign-in are sent after one confirmation naming the count. Deleting a trip asks whether to delete it everywhere or only from that device. Signed out, nothing is uploaded. A trip over `MAX_BODY_BYTES` (1 MB) stays in the browser only, and the app says so.
- The account page (`/account`) shows who is signed in, and lets them download or delete their account data. The "Account" link to it is shown only when `shareServerUrl` is on the app's origin.
- Set `signOutUrl` in `config.json` to show a "Sign out" link there, which is also how to switch account: your proxy's sign-out page (with tinyauth, `https://auth.example.com/logout`). Only an `http(s)` or relative address is taken. Signing out must end the session at the proxy.
- When a request to the server is redirected, or refused with `401` or `403` by something other than this server, the app says the session has ended. "Sign in again" loads the page from the network (`?ngsw-bypass`), so **the proxy must ask for sign-in on the app's pages**, not only on `/server/`. A trip fragment in the address may be lost on the way through the sign-in page.
- The installed app keeps working from its own copy while the session is over or the network is down. Its manifest is fetched with cookies. When its service worker takes over (within about 30 seconds of a first visit), it keeps a copy of `config.json` and of a map style named `map-style.json` or `deploy/map-style.json`, and answers with that when the proxy refuses them. Someone who leaves before that has no installed copy, and meets the sign-in page next time. The browser may still discard stored data. If it opens without its settings, open the app's address with `?ngsw-bypass` added. This loads it from the network, so the proxy can ask you to sign in. Don't clear site data, which deletes the trips kept in the browser. Do not protect the app with HTTP Basic auth alone: none of this was tried with it.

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
- `Y.applyUpdate` cannot be interrupted and can take quadratic time, so each update is examined first. Only maps under the trip's three root types are accepted, with at most 10,000 Yjs clients (one per editing session that changed something), 100,000 structs (about two per edit), and a bounded number of merge steps for concurrent writes. An update is also tried in a worker thread first, and refused if that takes over 3 seconds or runs it out of memory. Anything else is `422`, except an update that would wait for changes the server does not have, which is `409`. A room that reaches a limit takes no more changes: export the trip, import it and share the new one.
- Changes are merged one at a time. At most 20 requests wait, 8 of them from one client; further ones are answered `503` or `429` with `Retry-After`, and the app tries again. Without `TRUST_PROXY=1` behind a reverse proxy, everyone counts as one client.
- The server checks at startup that the worker runs, and does not start otherwise. A worker that fails later is answered `503`, so editors keep their changes and retry.
- The key holder can do anything an editor can, including removing every stop. There is no history to restore from: back up the database, or export the trip.
- The name shown beside a change is whatever the editor typed. The description of the change is made by the server.

## API

Bodies are JSON. Errors are `{ "error": { "code", "message" } }`; a 429 or 503 may carry `Retry-After`. Ids are 128 random bits, and whoever has one can read that item. Creating returns a `token` once; deleting needs it as `Authorization: Bearer <token>`. `GET /health` answers `{ "ok": true, "version": "<build>" }`; the version is `APP_VERSION`, set by the image build (`sha-<short commit>`), and `dev` otherwise.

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
