# Architecture

Scope is in `spec/product.md`, stack and design rules in `AGENTS.md`. This file says where things go.

## Layout

| Path                                 | Contents                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `projects/core/src`                  | Pure TypeScript, imported as `@roadtrip/core`. No Angular, DOM or I/O.    |
| `projects/core/src/testing`          | Fake providers, imported as `@roadtrip/core/testing`.                     |
| `projects/roadtrip-planner/src/app`  | The web app (static SPA).                                                 |
| `app/features/<name>`                | One folder per feature.                                                   |
| `app/providers`                      | One file per external service: token and `provideX()`.                    |
| `app/ui`                             | Wrappers around Optimus. Features import these, not `@openng/optimus-ui`. |
| `app/map`, `app/config`, `app/theme` | Map context, runtime config, theme.                                       |
| `projects/server`                    | Optional server: see its `README.md`.                                     |
| `e2e`                                | Playwright specs, one file per feature.                                   |

## Core contracts

- `Trip`, `Stop`, `TripSettings` are immutable JSON values. Route, days and totals are derived, never stored.
- Distances are meters, durations seconds (settings use minutes), fuel is mpg and price per US gallon.
- `createTrip`, `createStop`, `createId` build values. Time is passed in.
- Providers accept an `AbortSignal` and reject only with `ProviderError`.
- Each area has a module (`schedule`, `cost`, `handoff`, `export`, `share`, `trip-file`, `import`, `vehicle`) already exported from the root: fill its `index.ts`.
- Treat any trip from outside (file, link, import) as untrusted: pass it through `parseTrip` from `trip-file`. See "Trip files and validation".
- Changing a `Trip` field affects saved and shared data: bump `TRIP_SCHEMA_VERSION` once data exists in the wild.

## Costs

The engine is in core `cost`: `priceRoute(route, providers)` asks the providers for each leg's fuel price and toll, and the pure `estimateCosts` adds them to the hand-entered stop costs; `estimateTripCost` does both (for T11). The breakdown is by route leg unless `dayEndsMeters` (where each day ends along the route, from the start) is given. `RegionalFuelPriceProvider` and `PerMileTollProvider` use the bundled defaults.

## Vehicles and range

`VehicleStore` (`features/vehicles/vehicle-store.ts`) keeps the traveler's vehicles and the one in use in `localStorage`, not in the trip: they are not in trip files or share links. Choosing or saving one copies its mpg to `TripSettings.mpg`, which the cost estimate uses. Core `vehicle` has the `Vehicle` type (a union on `kind`: `fuel` or `electric`), `parseVehicle`, and `planRefuels({ stops, legs, settings, rangeMeters })`, which assumes a full start and refills only at stops with `refuel: true` (optional on `Stop`) and at its suggestions.

Electric vehicles have their own optional `Stop.charge` mark: the panel passes it to the planner as `refuel`, so a gas stop never counts as a charge. An electric vehicle uses the same planner with `refillRangeMeters` (80% of full), and `estimateChargeMinutes` gives the estimated charge time. It has no mpg: the cost panel passes `noFuel` to `estimateCosts`, so charging is shown as not estimated. The vehicle is not in the trip, so the public API and share links still use the trip's mpg. Chargers are the `charging` POI category (OpenStreetMap through Overpass), with connector types and power as listed there; the charger-type filter is applied in the app. `abetterRoutePlannerUrl` in `handoff` builds the link out.

## Trip store

`TripStore` (`app/features/trips/trip-store.ts`, `providedIn` root) is the only way features read or change saved trips. Import it from lazy code only: it brings in Yjs.

| Member                                                                                      | Notes                                                                                                                                           |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `trip()`                                                                                    | The open trip, an immutable `Trip`; null while loading or if storage failed. Loading picks the last opened trip and makes one if there is none. |
| `trips()`                                                                                   | `TripSummary` list, newest trip first. `label` is the name, numbered when trips share one.                                                      |
| `unsaved()`                                                                                 | True while a change has not reached storage. The switcher and trips page say so.                                                                |
| `error()`, `ready`                                                                          | Storage failure message; `ready` settles once loading ends.                                                                                     |
| `createTrip`, `openTrip`, `renameTrip`, `deleteTrip`, `exportTrip`, `importTrip`            | Async, run one at a time. Import always adds a new trip.                                                                                        |
| `joinTrip(update)`                                                                          | Stores a co-edited trip with its document history. Refuses one already saved.                                                                   |
| `addStop(init, index?)`, `updateStop(id, patch)`, `moveStop(id, toIndex)`, `removeStop(id)` | Synchronous edits to the open trip. `toIndex` is where the stop ends up.                                                                        |
| `addLink` / `updateLink` / `removeLink`, `addCost` / `updateCost` / `removeCost`            | By stop id. `updateStop` does not touch links or costs.                                                                                         |
| `updateSettings(patch)`, `rename(name)`                                                     |                                                                                                                                                 |

- Edits save themselves; there is no save call. A failed write sets `unsaved()` and is retried; a trip with unsaved changes stays in memory when another is opened. Export and delete work with storage full. `createTrip`, `importTrip` and `renameTrip` reject with `StorageError`. An edit that breaks the rules below throws `TripDataError` and changes nothing: catch it in forms. Wrap map longitudes to -180..180 (`lngLat.wrap()`), and give whole `visitMinutes`.
- Editing calls throw if no trip is open. Editing a stop that no longer exists does nothing (adding to one throws).
- An edit applies to whichever trip is open when it is made. After an `await`, check `trip()?.id` if that matters.

Notes for later tickets:

- `trip()` changes on every edit and is briefly null while switching trips. T04: derive the route from a `computed` whose `equal` compares stop coordinates (and `roundTrip`), so that editing a note does not re-route, and keep null from clearing state you want to keep.
- T06: each call to `updateStop` is a stored change. Debounce text such as notes, or commit it on blur.
- Imports of other formats use `addTrip(trip)`, which writes all stops at once as a new trip.
- Raising `TRIP_SCHEMA_VERSION` needs a migration: stored documents and files with another version are currently unreadable.

### Yjs document

One document per trip (IndexedDB `roadtrip:trip:<id>`) and one index of summaries (`roadtrip:index`). Open tabs pass updates to each other over a `BroadcastChannel`. `trip-doc.ts` holds every read and write.

| Root map   | Contents                                                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `meta`     | `schemaVersion`, `id`, `name`, `createdAt`, `updatedAt`                                                                                       |
| `settings` | One key per `TripSettings` field                                                                                                              |
| `stops`    | Stop id to a map of the stop's fields, plus `order`, `links` and `costs`. The last two are maps from item id to a map of fields plus `order`. |

- Deleted trip ids are kept in the index's `deleted` map, so that a concurrent save cannot list one again.
- Order is the `order` string (fractional index, `order-key.ts`), ties broken by id; it is not part of `Trip`. Moving a stop rewrites only that key, so a move and an edit made at the same time both survive, and nothing is duplicated. Never use a `Y.Array` for stops.
- Concurrent changes to different fields merge. Concurrent changes to one field, including a note's text or two moves of one stop, keep one of them. Deleting a stop or item wins over editing it.
- Sync providers attach to `store.doc`, which is replaced when another trip is opened (track `trip()?.id`). Their updates appear in `trip()`, unvalidated: check them first, as co-editing does.

### Trip files and validation

`trip-file` in core: `parseTrip`, `parseStop`, `parseSettings`, `parseLink`, `parseCost`, `parseTripName` take `unknown`, return a fresh value with only the known fields, and throw `TripDataError`. Limits are in `TRIP_LIMITS`; links must be absolute http or https. `serializeTripFile(trip, now)` and `parseTripFile(text)` handle the backup format `{ format: 'roadtrip-planner/trip', version: 1, exportedAt, trip }`, at most `MAX_TRIP_FILE_BYTES` (10 MB). There is no cap on stops; whoever reads other input (T10, T17) must bound its size.

### GPX and KML import

`import` in core: `parseRouteFile(text, { now, fallbackName })` returns `{ trip, warnings }` or throws `TripDataError`; `decodeRouteFile(bytes)` gets the text. Its own XML reader (`import/xml.ts`) refuses DOCTYPEs. Files are limited to `MAX_IMPORT_FILE_BYTES` (20 MB) and links to `MAX_IMPORT_LINKS` per stop; places are not capped, so keep the reading linear in the file size. Stops come from waypoints or KML points (ordered by a matching GPX route), else route points, else the ends of a line. KML files the app writes mark round trips in `ExtendedData`.

### Share links

`share` in core: `encodeShareTrip(trip)` and `decodeShareTrip(text)`, both async. The text is `<SHARE_VERSION>.<base64url of raw-deflated trip JSON>`; the app's link is `<base>share#<text>`. Decoding validates with `parseTrip`, throws `TripDataError`, and stops at `MAX_SHARE_BYTES` (2 MB) of output. The share page (`features/share`) never touches `TripStore`.

## Co-editing

`app/features/coediting` (lazy code only). `CoEditing` starts a `SyncSession` for the open trip when this browser holds a key for it; the session exchanges Yjs updates with the server's room over HTTP and applies the answers to `TripStore.doc`, which saves and publishes them. `shared-doc.ts` (`checkSharedDoc`) and `protocol.ts` are also imported by the server, so they, `trip-doc.ts` and `order-key.ts` must stay free of Angular and the DOM. A change to the document layout must be allowed in `checkSharedDoc` and `inspectUpdates`, or the server refuses it.

- Bytes from elsewhere go through `newPartOf` (when there is a document to add them to) and then `inspectUpdates`, and only what they return and accept is applied. An update that would wait for missing changes is refused there too (`IncompleteUpdateError`). The server also rehearses the apply in a worker with a time limit (`merge-guard.ts`), and reads, tries and saves a room in one turn of that guard: any new write to a room's state must be made in a turn.
- `inspectUpdates` runs before any `Y.applyUpdate` of such bytes. Applying cannot be interrupted and can take quadratic time, so it refuses whatever a trip does not use (lists, text, other root types) and bounds editing sessions, history and concurrent writes (`UPDATE_LIMITS`). A document that needs a `Y.Array` or `Y.Text` needs a new bound there first.
- Delete trips through `CoEditing.deleteTrip`, not `TripStore`, so that a shared trip's room is ended or stays listed.

## Adding things

**A panel.** Each planner slot is already placed: replace the contents of your component (`features/<name>/...`), keeping its class name and selector. `PlannerPage` should not need edits.

| Slot                                                                                   | Owner    |
| -------------------------------------------------------------------------------------- | -------- |
| `TripSwitcher`                                                                         | T02      |
| `RoutePanel`, `RouteMapLayers`                                                         | T04      |
| `StopSchedule` (`daily-legs/stop-schedule.ts`, input `stopId`; in each stop-list item) | T05      |
| `DailyLegsPanel`, `OvernightMapLayers`                                                 | T05      |
| `StopDetails` (input `stopId`; in each stop-list item, below `StopSchedule`)           | T06      |
| `CostsPanel`                                                                           | T07      |
| `DiscoveryPanel`, `DiscoveryMapLayers`                                                 | T08      |
| `HandoffPanel`                                                                         | T09      |
| `SharePanel`                                                                           | T10      |
| `VehiclePanel`                                                                         | T14, T15 |

Use `<app-panel heading="...">` for the side-panel section.

**Map content.** `*MapLayers` components render inside `<mgl-map>`, so `mgl-marker`, `mgl-layer` and `mgl-geojson-source` work in their templates. For imperative work (clicks, `fitBounds`), inject `MapContext` and react to its `map()` signal, which is null until loaded. Offer a keyboard alternative for anything done on the map.

**Map clicks add a stop** (`RouteMapLayers`). A layer that handles its own clicks must claim them by calling `event.preventDefault()` in its handler, or a stop is added under the feature too: `map.on('click', layerId, (event) => { event.preventDefault(); ... })`, or `(layerClick)="$event.preventDefault()"` on `<mgl-layer>`. DOM markers and popups need nothing.

**The view** is the user's: it is framed when a trip opens, then moves only to show a newly added or selected stop that is out of sight.

**A route.** `/`, `/trips`, `/share`, `/print` and `/join` exist; replace the page component. For a new one, add a `loadComponent` entry above `**` in `app.routes.ts` and give it a `title` and an `h1`.

**A provider adapter.** Implement the core interface and change only the factory in `app/providers/<service>.provider.ts`; it may `inject(RUNTIME_CONFIG)`. Until then every call rejects with `not-configured`. An adapter the server must share (T11) belongs in core, with its HTTP function passed in.

**A UI wrapper.** One file per wrapper, `app/ui/<name>.ts`, with its spec beside it; no barrel file. So that parallel tickets do not both create one, only the named owner adds these; later tickets import them.

| Wrapper                                            | Owner      |
| -------------------------------------------------- | ---------- |
| `button`, `panel`                                  | T01 (done) |
| `input-text`, `dialog`                             | T02 (done) |
| `autocomplete`, `toggle`, `input-number`, `select` | T04        |
| `textarea`                                         | T06        |
| `checkbox`                                         | T08 (done) |

The T04 wrappers are on native elements, like `dialog`, to keep `CommonModule` out of the bundle: `Autocomplete<T>` (`[(query)]`, `options`, `optionLabel`, `status`, `(selected)`), `Toggle` (`[(checked)]`), `InputNumber` (`[(value)]`, `number | null`) and `Select` (`[(value)]`, `options` of `{ value, label }`). The last three also work with `[formField]`, and emit `touch` on blur. None needs a theme beyond `inputtext`.

`TimeInput` (`ui/time-input.ts`, T05; `[(value)]` as `HH:MM`, '' while unfinished) uses the `inputtext` theme.

A wrapper not listed is named after the ticket's need (`ui/date-picker.ts`); tell the orchestrator so parallel tickets do not duplicate it.

**A second map (T10).** `TripMap` and its layers belong to the planner and read planner state. The share page gets its own `features/share/share-map.ts` with its own `<mgl-map>` (after `loadMapStyles()`; style from `RUNTIME_CONFIG`, `MAP_ATTRIBUTION` from `app/map`) and its own `share-map-layers.ts`, fed by inputs from the decoded trip. Provide `MapContext` there if layers need it.

## Route and selected stop

`RouteState` (`app/features/route-builder/route-state.ts`, root, lazy code only) is how features read the route. Do not call the routing provider's `route` yourself for the trip's own path.

| Member                                                         | Notes                                                                                                                                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `route()`                                                      | `RouteResult` for the open trip's current stops, or null (fewer than two stops, loading, failed). `legs[i]` starts at `trip().stops[i]`; in a round trip the last leg returns to the first stop. |
| `status()`, `error()`, `retry()`                               | `idle`, `loading`, `ready` or `error`, with a user-facing message. The route panel already shows these.                                                                                          |
| `drawnRoute()`                                                 | For map drawing only: keeps the previous line while the next loads, so it may not match the stops.                                                                                               |
| `selectedStop()`, `selectedStopId()`, `selectStop(id \| null)` | Shared by the list and markers. A removed stop or one from another trip reads as null. Selecting scrolls its row into view and pans the map if it is out of sight.                               |

It re-routes only when stop positions, their order or `roundTrip` change, after 250 ms of quiet, and aborts stale requests. A 429 is retried by `retryRateLimited` in the routing and geocoding provider factories. Distances and durations are formatted with `route-builder/format.ts`.

**The stop list.** `route-builder/stop-list*.ts` belong to T04: T05 fills `StopSchedule` (day breaks, arrival times, overnight controls) and T06 fills `StopDetails`, so neither edits the list. Each is created once per stop, so keep them light and put trip-wide computation in a shared service. A row is cloned while dragged, so it must not depend on unique ids inside the clone. To add a stop from elsewhere (T08), call `TripStore.addStop(init, index?)`; the list, map and route follow.

## Daily schedule

Core `scheduleTrip({ stops, legs, settings })` (`schedule/`) splits a routed trip into `days`. It is pure; use it from T07 (per-day costs) and T18 (pass legs with adjusted `durationSeconds`).

- `legs[i]` starts at `stops[i]`, as in `RouteResult`. It returns no days for fewer than two stops or legs that do not match.
- A day ends at a stop marked `overnight`, where driving reaches `maxDriveMinutesPerDay`, or at a stop whose visit runs past the next day's start (`night.longVisit`). Visits move the clock, not the drive total; one at the start delays day 1. A chosen night up to `OVERNIGHT_GRACE_SECONDS` (2 h) past the limit is driven to, and the day reports `overLimitSeconds`.
- Each `Day` has `driveSeconds`, `distanceMeters`, `startMinutes`, `arrivalMinutes` (minutes after 00:00 of the first day), `dayOffset`, `date`, `visits` and `night` (null on the last day). A stop slept at is in the day it ends. A night with `stopId: null` is a suggestion, partway along `legs[night.legIndex]`; it has no stop and so no stop costs.
- `dayWaypoints(stops, schedule)` gives the stops and suggested nights with the day ends `navigationLinks` takes. The cost panel passes cumulative `distanceMeters` to `estimateCosts` as `dayEndsMeters`.
- `pointAlongLeg`, `locateDriveTime` and `nearestRoutePoint` convert between drive time and places on the route.

In the app, `ScheduleState.schedule()` (`features/daily-legs/schedule-state.ts`, root, lazy code only) is the open trip's schedule, or null. While a changed route loads it keeps the previous one, with `stale()` true. A kept or moved night is an ordinary stop with `overnight: true`, named "Overnight near ...".

## Initial bundle

About 342 kB of the 500 kB warning budget is used. **T04, T05 and T08 (and anyone else) must check `pnpm build`.** Anything imported by `app.config.ts`, `app.ts` or a provider file lands in the initial bundle; keep UI libraries, CDK and MapLibre behind lazy routes. Components that import `CommonModule` (many Optimus ones, including its dialog) or `DatePipe` pull `@angular/common` code into the initial bundle even from lazy routes, about 11 to 18 kB; check before adding one. `app/ui/dialog` uses the native element for this reason.

`app/theme/theme.ts` includes only the themes of the Optimus components in use. **The owner of a `ui/` wrapper must add its component's theme there** (`@openng/optimus-ui-themes/aura/<component>`, plus any component it renders inside, such as an overlay list or checkbox), or it renders unstyled. Components with option lists also need Aura's global `css` (`aura/css`).

MapLibre's stylesheet is not in the initial styles: it is built as `maplibre.css` and linked by `loadMapStyles()` in `app/map`. Every map, T10's included, awaits it before creating `<mgl-map>`. The file name is not hashed; the `?v=` MapLibre version on the link busts caches, so cache it by full URL.

## Server

`projects/server` (Hono, `node:sqlite`) holds the share service, co-editing sync, the public API and the provider proxy, and reuses core for validation, routing, scheduling and costs. It is bundled by esbuild into one file. The proxy forwards only the requests core's adapters make: a change to what an adapter sends must be allowed in `proxy.ts` too. The app's side is `features/share/share-server.ts`.

## Runtime configuration

`coverageUrl` (empty by default) is the outline of the routed area: `map/coverage.ts` loads it and `features/planner/coverage-map-layers.ts` draws it; `deploy/maps/build-maps.sh` writes the file.

`public/config.json` is read at startup; edit the deployed copy, no rebuild. Keys and defaults are in `app/config/runtime-config.ts`. Invalid values, or a file that does not load within 5 seconds, fall back to the defaults. Relative URLs resolve against the app's base URL. Service URLs are base URLs with no trailing slash (one is stripped on load), so adapters append `/path`. The service worker fetches it from the network first: see "Installing and updates".

The default `mapStyleUrl` is a local style drawing public OSM raster tiles, **for development only** (see "Basemap" in `README.md`; the tile usage policy also rules out prefetching or offline caching). Point it at any MapLibre style JSON. `pmtiles://` sources also need the `pmtiles` protocol registered, which is not done. Routing and geocoding endpoints and their usage terms are in `README.md`. The Overpass default is the public server, for light use only (`README.md`).

## Signed-in user

`Session` (`app/features/account/session.ts`, root) is who is signed in behind forward auth. It asks only a server in `shareServerUrl` that is on the app's origin. `AccountBar` shows it.

| Member               | Notes                                                                                                                                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server`             | The server's base address, or `''` when no server can know the user.                                                                                                                                                                                  |
| `status()`           | `unknown` (no answer: no server, or offline at start), `anonymous`, `signed-in` or `expired`.                                                                                                                                                         |
| `user()`             | `{ id, name, email }` or null. Key anything per user on `id` (opaque and stable). Kept while the server cannot be reached; null once it says otherwise. Not stored: a reload without a network has no user.                                           |
| `fetch(path, init?)` | Use for every request as the user. Same-origin cookies; rejects with `SignInRequiredError`, setting `expired`, on a redirect or a proxy's `401`/`403`; rejects like `fetch` offline. The server's own errors (with `error.code`) are returned to you. |
| `refresh()`          | Asks again. Also happens when the app comes back into view or online.                                                                                                                                                                                 |
| `signIn()`           | Full page load past the service worker (`?ngsw-bypass`, removed in `main.ts`).                                                                                                                                                                        |

`user()` can change from one person to another without passing through null (sign in as someone else in another tab). Compare `id` before sending anything that belongs to a user; the cookie, not the app, decides who a request is from.

`public/sw.js` makes a refused `config.json` or map style count as a network failure, so the copy kept is used.

## Account trips

`AccountSync` (`app/features/account/account-sync.ts`, lazy code only; injected by the trip switcher and the trips page) keeps the trips the user linked in step with `/api/account/trips`. Nothing is uploaded for a trip that is not linked.

- `localStorage` `roadtrip:account` (`account-links.ts`) holds, per linked trip, the user's `id`, the server revision, a hash and the `updatedAt` of the trip when last in step (`base`, `at`), a hash of what was last sent, plus notices not yet dismissed. No trip content.
- A pass lists the account and compares each of the signed-in user's links: only changed here, it is saved; only changed in the account, `TripStore.replaceTrip` writes what differs into the document; both, `TripStore.forkTrip` moves this browser's version to a new, linked trip and the account's takes the old id. A co-edited trip is never written to from the account: it shows a conflict, settled with `keepBoth`.
- Passes and actions run one at a time, across tabs with the Web Locks API where there is one. They run after edits (5 s), every minute, when the app comes back into view or online, and when the user changes. Nothing syncs while the browser cannot store trips.
- Every request sends `X-Roadtrip-User`; the server refuses it if the session now belongs to someone else.
- Dialogs that remove the account copy remember its revision when they open, so only the version the user was shown is removed.
- Known limitation: a note still waiting to be saved (being typed) is applied over a version that arrives from another device. After a fork in another tab, that tab's draft lands on the account's version, so it can replace the other device's note everywhere: no copy of it is kept.
- A trip removed from the account elsewhere is unlinked, never re-created. Delete trips through the trips page, which also forgets the link.

## Hosting

The build output is `dist/roadtrip-planner/browser`. The host must serve `index.html` for unknown paths. Self-hosting (`deploy/`) and the cache headers a host needs are in `README.md`.

## Installing and updates

Production builds are an installable PWA with `@angular/service-worker` (`ngsw-config.json`). The registered script is `public/sw.js`, which imports Angular's worker and keeps it away from other origins and from `server/` and `tiles/` beside the app, so **map tiles are not cached** by it. The one exception is in "Offline access".

- App files are cached at install, by content hash. A new build is offered through `app/pwa/update-prompt.ts`; nothing reloads by itself. A new top-level file type must be added to the asset group, and editing a hashed file on the server after the build breaks the cached app.
- `config.json` and the map styles (`map-style.json`, `deploy/map-style.json`) are not hashed, so a deployment may replace them. They are fetched from the network first; the copy kept is used only when that fails or takes over 3 s. `app/pwa/keep-settings.ts` asks for `config.json` and the configured map style (if on the app's origin) once the service worker takes control, so that a single visit leaves a copy.
- Patterns in `ngsw-config.json` with a leading `/` are not prefixed with the base href. Keep `dataGroups` URLs relative. The `!/server/**` and `!/tiles/**` navigation exclusions do not apply on a subpath deployment; there only `public/sw.js`, which works from its own address, keeps the worker away from those paths.
- The development server has no service worker. `e2e/pwa.spec.ts` builds the app to test it.

## Offline access

`app/features/offline` (lazy code only). Trips and notes are in IndexedDB and the app is installed by the service worker, so they need nothing more; edits are sent by account sync and co-editing once online.

- `SavedRoutes` keeps each trip's last route (10 trips) in Cache Storage. `RouteState` uses it when the router cannot be reached and the places are unchanged.
- `OfflineMap` saves one map: the tiles within `CORRIDOR_METERS` of a route, whole zoom levels from the coarsest, at most `MAX_TILES` and `MAX_BYTES`. What is saved is described in `localStorage` `roadtrip:offline-map`. A new one is downloaded into its own cache and replaces the old only on success. Deleting the trip removes it.
- Only tiles under the app's own `tiles/`, named by a kept style (`map-style.json` or `deploy/map-style.json`), may be saved (`basemap.ts`). Any other basemap, the default OpenStreetMap raster one included, is never saved.
- `public/sw.js` answers a `tiles/` request from the saved map only when the network does not (3 s), and adds nothing to it. Downloads are marked with a header, so that they are never answered from a saved map. Angular's worker never sees these requests.
- Glyphs are not saved: MapLibre draws the labels with a local font when they cannot be fetched.

## Tests

| Command            | Covers                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test`        | Web app unit tests                                                                                                                                |
| `pnpm test:core`   | Type-check and test core                                                                                                                          |
| `pnpm test:server` | Type-check and test the server                                                                                                                    |
| `pnpm e2e`         | Playwright and axe in installed Google Chrome, at 1280px and 360px. `E2E_PORT` sets the port (default 4300); give each parallel worktree its own. |

In e2e specs import `test` from `./fixtures`: it blocks all non-localhost requests and marks the first-run tutorial (`features/tutorial`) as seen. Its step texts quote on-screen labels: change them together. To build a route, call `stubServices(page)` from `e2e/stubs.ts` before `goto`: it answers geocoding (the places in `PLACES`) and routing, and returns the route requests made.
