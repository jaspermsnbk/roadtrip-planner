# T19 Offline access (F16)
- Itinerary and notes readable offline; PMTiles cached for the route corridor; offline edits sync later.

Self-hosting follow-ups from T13 review (minor): README says to raise RATE_LIMIT_* in compose.yaml but none are listed (add under server.environment; real_ip edits need `up -d --build`); .env.example should say PUBLIC_URL must match the page origin with WEB_BIND; photon restart `on-failure:3`; prefer one merged Valhalla extract; state Docker Compose v2 + BuildKit prerequisite; serve 3rdpartylicenses.txt.

From T12 review (minor): after the service worker takes control, fetch config.json and the map style once so first-visit offline works; fix the `databases()` comment in trip-store.ts (a wrongly omitted trip is not re-listed); note that ngsw `!/server/**` exclusions do not apply on subpath deploys; state the 2 MB share limit in README.

## Leftover co-editing items from T16 review
- `merge-guard.ts`: a broken or missing worker answers 422 "take too long", and clients stop syncing. Answer 5xx and check the worker at startup.
- `rooms.ts`: 5 editors pushing at once get some 503s (clients retry). Do read, inspect, trial and apply in one guard turn.
- Refuse updates that wait on unknown values in the inspector, before the trial (about 2.5 s each now).
- The 20-slot merge queue is shared; add a per-client cap.

## Leftover item from T15 review
- Choosing or saving a gas vehicle writes its mpg into the trip settings, so on a co-edited trip it changes everyone's fuel estimate (T14 with T16).
