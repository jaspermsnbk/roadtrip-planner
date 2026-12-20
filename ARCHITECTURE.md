# Architecture

Scope is in `SPEC.md`, stack and design rules in `AGENTS.md`. This file says where things go.

## Layout

| Path | Contents |
|---|---|
| `projects/core/src` | Pure TypeScript, imported as `@roadtrip/core`. No Angular, DOM or I/O. |
| `projects/core/src/testing` | Fake providers, imported as `@roadtrip/core/testing`. |
| `projects/roadtrip-planner/src/app` | The web app (static SPA). |
| `app/features/<name>` | One folder per feature. |
| `app/providers` | One file per external service: token and `provideX()`. |
| `app/ui` | Wrappers around Optimus. Features import these, not `@openng/optimus-ui`. |
| `app/map`, `app/config`, `app/theme` | Map context, runtime config, theme. |
| `e2e` | Playwright specs, one file per feature. |

## Core contracts

- `Trip`, `Stop`, `TripSettings` are immutable JSON values. Route, days and totals are derived, never stored.
- Distances are meters, durations seconds (settings use minutes), fuel is mpg and price per US gallon.
- `createTrip`, `createStop`, `createId` build values. Time is passed in.
- Providers accept an `AbortSignal` and reject only with `ProviderError`.
- Each area has a module (`schedule`, `cost`, `handoff`, `export`, `share`, `trip-file`, `import`, `vehicle`) already exported from the root: fill its `index.ts`.
- Validating untrusted trip data is not written yet. T02 adds it in `trip-file`; T10 and T17 reuse it.
- Changing a `Trip` field affects saved and shared data: bump `TRIP_SCHEMA_VERSION` once data exists in the wild.

## Adding things

**A panel.** Each planner slot is already placed: replace the contents of your component (`features/<name>/...`), keeping its class name and selector. `PlannerPage` should not need edits.

| Slot | Owner |
|---|---|
| `TripSwitcher` | T02 |
| `RoutePanel`, `RouteMapLayers` | T04 |
| `DailyLegsPanel`, `OvernightMapLayers` | T05 |
| `StopDetails` (input `stopId`; T04's stop list renders it) | T06 |
| `CostsPanel` | T07 |
| `DiscoveryPanel`, `DiscoveryMapLayers` | T08 |
| `HandoffPanel` | T09 |
| `SharePanel` | T10 |
| `VehiclePanel` (empty until v2) | T14, T15 |

Use `<app-panel heading="...">` for the side-panel section.

**Map content.** `*MapLayers` components render inside `<mgl-map>`, so `mgl-marker`, `mgl-layer` and `mgl-geojson-source` work in their templates. For imperative work (clicks, `fitBounds`), inject `MapContext` and react to its `map()` signal, which is null until loaded. Offer a keyboard alternative for anything done on the map.

**A route.** `/`, `/trips`, `/share` and `/print` exist; replace the page component. For a new one, add a `loadComponent` entry above `**` in `app.routes.ts` and give it a `title` and an `h1`.

**A provider adapter.** Implement the core interface and change only the factory in `app/providers/<service>.provider.ts`; it may `inject(RUNTIME_CONFIG)`. Until then every call rejects with `not-configured`. An adapter the server must share (T11) belongs in core, with its HTTP function passed in.

**A UI wrapper.** One file per wrapper, `app/ui/<name>.ts`, with its spec beside it; no barrel file. So that parallel tickets do not both create one, only the named owner adds these; later tickets import them.

| Wrapper | Owner |
|---|---|
| `button`, `panel` | T01 (done) |
| `input-text`, `dialog` | T02 |
| `autocomplete`, `toggle`, `input-number`, `select` | T04 |
| `textarea` | T06 |
| `checkbox` | T08 |

A wrapper not listed is named after the ticket's need (`ui/date-picker.ts`); tell the orchestrator so parallel tickets do not duplicate it.

**A second map (T10).** `TripMap` and its layers belong to the planner and read planner state. The share page gets its own `features/share/share-map.ts` with its own `<mgl-map>` (style from `RUNTIME_CONFIG`, `MAP_ATTRIBUTION` from `app/map`) and its own `share-map-layers.ts`, fed by inputs from the decoded trip. Provide `MapContext` there if layers need it.

## Initial bundle

About 458 kB of the 500 kB warning budget is used. **T04, T05 and T08 (and anyone else) must check `pnpm build`.** Anything imported by `app.config.ts`, `app.ts` or a provider file lands in the initial bundle; keep UI libraries, CDK and MapLibre behind lazy routes.

## Runtime configuration

`public/config.json` is read at startup; edit the deployed copy, no rebuild. Keys and defaults are in `app/config/runtime-config.ts`. Invalid values, or a file that does not load within 5 seconds, fall back to the defaults. Relative URLs resolve against the app's base URL. Service URLs are base URLs with no trailing slash (one is stripped on load), so adapters append `/path`. A service worker (T12) must not serve it stale.

The default `mapStyleUrl` is a blank local style: **no basemap is chosen yet**. Point it at any MapLibre style JSON. `pmtiles://` sources also need the `pmtiles` protocol registered, which is not done. Routing and geocoding endpoints and their usage terms are in `README.md`. The Overpass default is a placeholder until T08 confirms it.

## Hosting

The build output is `dist/roadtrip-planner/browser`. The host must serve `index.html` for unknown paths.

## Tests

| Command | Covers |
|---|---|
| `pnpm test` | Web app unit tests |
| `pnpm test:core` | Type-check and test core |
| `pnpm e2e` | Playwright and axe in installed Google Chrome, at 1280px and 360px. `E2E_PORT` sets the port (default 4300); give each parallel worktree its own. |

In e2e specs import `test` from `./fixtures`: it blocks all non-localhost requests.
