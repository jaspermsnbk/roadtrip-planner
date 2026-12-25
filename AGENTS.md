You are an expert in TypeScript, Angular, and scalable web application development. You write functional, maintainable, performant, and accessible code following Angular and TypeScript best practices.

## TypeScript Best Practices

- Use strict type checking
- Prefer type inference when the type is obvious
- Avoid the `any` type; use `unknown` when type is uncertain

## Angular Best Practices

- Always use standalone components over NgModules
- Must NOT set `standalone: true` inside Angular decorators. It's the default in Angular v20+.
- Do NOT set `changeDetection: ChangeDetectionStrategy.OnPush` explicitly. `OnPush` is the default in Angular v22+.
- Use signals for state management
- Implement lazy loading for feature routes
- Do NOT use the `@HostBinding` and `@HostListener` decorators. Put host bindings inside the `host` object of the `@Component` or `@Directive` decorator instead
- Use `NgOptimizedImage` for all static images.
  - `NgOptimizedImage` does not work for inline base64 images.

## Accessibility Requirements

- It MUST pass all AXE checks.
- It MUST follow all WCAG AA minimums, including focus management, color contrast, and ARIA attributes.

## Components

- Keep components small and focused on a single responsibility
- Use `input()` and `output()` functions instead of decorators
- Use `model()` for two-way bound properties with `[(prop)]` syntax instead of pairing `input()` with `output()`
- Use `computed()` for derived state
- Use `linkedSignal()` for state derived from multiple reactive sources that must stay synchronized
- Prefer inline templates for small components
- Prefer Signal Forms (`@angular/forms/signals`) for new forms. They are stable in Angular v22+ and provide signal-based state, type-safe field access, and schema-based validation
- When not using Signal Forms, prefer Reactive forms instead of Template-driven ones
- Do NOT use `ngClass`, use `class` bindings instead
- Do NOT use `ngStyle`, use `style` bindings instead
- Do NOT import `CommonModule`, import only the directives and pipes the template uses, such as `AsyncPipe` or `DatePipe`
- When using external templates/styles, use paths relative to the component TS file.

## State Management

- Use signals for local component state
- Use `computed()` for derived state
- Keep state transformations pure and predictable
- Do NOT use `mutate` on signals, use `update` or `set` instead

## Templates

- Keep templates simple and avoid complex logic
- Use native control flow (`@if`, `@for`, `@switch`) instead of `*ngIf`, `*ngFor`, `*ngSwitch`
- Use the async pipe to handle observables
- Do not assume globals like (`new Date()`) are available.

## Services

- Design services around a single responsibility
- Prefer the `@Service` decorator over `@Injectable({providedIn: 'root'})` for new singleton services (Angular v22+)
- Use the `inject()` function instead of constructor injection

## Project

Free, open-source (MIT), local-first road trip planner. `spec/product.md` is the source of truth for features and scope.

## Tech Stack

This is the proposed stack. Check `package.json` for what is actually installed.

### Web app

- Angular 22, TypeScript, pnpm
- Client-rendered static SPA. **No SSR.**
- Signals for UI state; Angular CDK drag-drop for reordering stops
- Components: Optimus UI (`@openng/optimus-ui`, MIT fork of PrimeNG). Do not add PrimeNG.
- Styling: Tailwind CSS v4, with `@openng/optimus-ui-tailwindcss` and Optimus theme tokens (CSS variables)
- Map: MapLibre GL JS through `@maplibre/ngx-maplibre-gl`
- Basemap: Protomaps PMTiles (OpenStreetMap data)
- Trip state: Yjs document persisted to IndexedDB (`y-indexeddb`)
- PWA: `@angular/service-worker`; offline corridor tiles (F16) need custom caching
- Unit tests: Vitest. End-to-end tests: Playwright.

### Core library

Pure TypeScript with no Angular and no I/O, shared by the web app and the server: trip schema, daily-leg scheduler, cost engine, GPX/KML import and export, navigation app URL builders, share-link codec, provider interfaces.

### Server (optional)

Hono on Node, SQLite by default. Provider proxy and cache, public API (F6), share service (F10), and co-editing sync in v2. The web app must not require it.

### Data providers

Every external service sits behind an interface in the core library.

| Need | Default |
|---|---|
| Routing | Valhalla (self-hosted regional extract) |
| Geocoding | Photon or Nominatim |
| Points of interest | Overpass, through a caching proxy |
| Fuel and toll prices | Regional estimates, labeled "estimated" |

Do not use the public OSRM demo server or public OSM raster tiles in production.

## Design Rules

- Wrap Optimus components in a local `ui/` layer so the library can be replaced.
- Keep share-link trip data in the URL fragment so it never reaches a server.
- No feature may require an account. No caps on stops, trips or days.
- Keep OpenStreetMap attribution visible on the map.

## Open Questions

- Do Optimus UI and `ngx-maplibre-gl` both support the installed Angular version?
- Do Optimus form components work with Signal Forms?
- Is there a reliable free source for fuel and toll prices?

## Ticket tracking

Every ticket is tracked in the repo and on GitHub. The repo is the source of truth.

- New work: add `spec/tickets/T<nn>-<slug>.md` and a row in `spec/tickets/README.md`, then run `node scripts/sync-tickets.mjs --apply`.
- Any status change: update the row, then run the sync.
- Run the sync only from the up-to-date `main` checkout: an older copy of the files would overwrite newer issues.
- Do not create or edit ticket issues by hand. See `spec/process/issue-tracking.md`.
