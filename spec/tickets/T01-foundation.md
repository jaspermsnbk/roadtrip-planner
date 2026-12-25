# T01 Foundation
Set up the structure every other ticket builds on. No features.
- Remove SSR: `server.ts`, `main.server.ts`, server config/routes, client hydration, `@angular/ssr`, `@angular/platform-server`, express and related scripts/types. Output is a static SPA.
- Use pnpm everywhere (`angular.json` says npm; fix it and the line in `AGENTS.md`).
- Core library at `projects/core/src` (pure TS, no Angular/DOM/I/O), imported as `@roadtrip/core`, with its own Vitest run: `pnpm test:core`.
- In core, define the domain contracts: Trip, Stop (with note, visit duration, reference links, costs), TripSettings, RouteResult/Leg, and interfaces RoutingProvider (route + matrix), GeocodingProvider, PoiProvider, FuelPriceProvider, TollProvider, TrafficProvider. Include fake providers for tests.
- App shell: header, lazy routes, a planner layout (side panel + map area, stacked on phones) with clearly separated placeholder slots so later tickets add components without editing each other's files.
- Runtime configuration for provider base URLs (no rebuild needed to change them).
- Tailwind v4 with `@openng/optimus-ui-tailwindcss`, correct CSS layer order, Optimus theme tokens usable as utilities. A local `ui/` folder for Optimus wrappers.
- MapLibre CSS loaded; an empty map renders with visible OSM attribution.
- Playwright + axe: `pnpm e2e` with one smoke test; port configurable via `E2E_PORT`; uses installed Google Chrome.
