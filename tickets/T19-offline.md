# T19 Offline access (F16)
- Itinerary and notes readable offline; PMTiles cached for the route corridor; offline edits sync later.

Self-hosting follow-ups from T13 review (minor): README says to raise RATE_LIMIT_* in compose.yaml but none are listed (add under server.environment; real_ip edits need `up -d --build`); .env.example should say PUBLIC_URL must match the page origin with WEB_BIND; photon restart `on-failure:3`; prefer one merged Valhalla extract; state Docker Compose v2 + BuildKit prerequisite; serve 3rdpartylicenses.txt.

From T12 review (minor): after the service worker takes control, fetch config.json and the map style once so first-visit offline works; fix the `databases()` comment in trip-store.ts (a wrongly omitted trip is not re-listed); note that ngsw `!/server/**` exclusions do not apply on subpath deploys; state the 2 MB share limit in README.
