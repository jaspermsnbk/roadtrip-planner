# Road Trip Planner

Free, open-source, local-first road trip planner. See `SPEC.md` for scope and `ARCHITECTURE.md` for the code layout.

## Development

Requires Node 24 and pnpm (and Google Chrome for end-to-end tests).

```bash
pnpm install
pnpm start       # http://localhost:4200
pnpm build       # static, installable SPA in dist/roadtrip-planner/browser
pnpm test        # web app unit tests
pnpm test:core   # core library type-check and tests
pnpm test:server # optional server type-check and tests
pnpm e2e         # Playwright + axe; set E2E_PORT to change the port
```

The default map style, `map-style.json`, loads raster tiles from `tile.openstreetmap.org`: for development only. Point `mapStyleUrl` in `config.json` at another style before deploying.

## Optional server

Short, revocable share links, a public API and a caching provider proxy: see [`projects/server/README.md`](projects/server/README.md). The app works without it.

## Routing and place search

Both service URLs are set in `config.json` (`routingUrl`, `geocodingUrl`).

**Routing (Valhalla).** The default is `http://localhost:8002`. For development, run your own with a regional extract, for example:

```bash
mkdir -p custom_files
docker run -dt --name valhalla -p 8002:8002 -v $PWD/custom_files:/custom_files \
  -e tile_urls=https://download.geofabrik.de/europe/andorra-latest.osm.pbf \
  ghcr.io/valhalla/valhalla-scripted:latest
```

Without Docker, you can point `routingUrl` at `https://valhalla1.openstreetmap.de`, the public server run by FOSSGIS, for light development use only. Its [terms](https://fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/) allow at most one request per second, require OpenStreetMap attribution and forbid high-traffic sites; Valhalla also [asks](https://github.com/valhalla/valhalla#demo-server) apps published to end users to tell them. It limits how far apart the stops of one request may be, so a single very long leg fails there. Do not deploy with it.

**Place search (Photon).** The default is `https://photon.komoot.io`, komoot's public demo server. It is fine for occasional searches, is throttled under heavy use and has no availability guarantee ([terms](https://photon.komoot.io)). Debounce search-as-you-type, and [host your own](https://github.com/komoot/photon) for anything more.

The public OSRM demo server is not used.

## Cost estimate defaults

The defaults are bundled in `projects/core/src/cost/defaults.ts`, are not updated automatically and are labeled as estimates in the app. All are US dollars; trips in another currency get no estimate, only the user's own fuel price.

**Fuel.** Retail regular gasoline including taxes, week of 2026-12-14, from the U.S. Energy Information Administration's [Gasoline and Diesel Fuel Update](https://www.eia.gov/petroleum/gasdiesel/) (released 2026-12-15, retrieved 2026-12-19), in dollars per US gallon:

| Region                          | Price |
| ------------------------------- | ----- |
| East Coast                      | 3.346 |
| Midwest                         | 3.130 |
| Gulf Coast                      | 2.944 |
| Rocky Mountain                  | 3.098 |
| West Coast excluding California | 3.916 |
| California                      | 5.051 |
| U.S. average (anywhere else)    | 3.393 |

A leg is priced where it starts. The default fuel economy of 25 mpg is an unsourced assumption; enter your own car's figure. The region outlines are hand-drawn approximations, so places near a border may get the neighbouring region's price.

**Tolls.** 10.6 cents per mile: the Ohio Turnpike's 2026 cash/card rate for passenger cars, from the [Ohio Turnpike](https://www.ohioturnpike.org/) news release of 2026-12-16 (retrieved 2026-12-19), which also announces 10.9 cents from 2027-01-01. It is one road's rate, not an average (no sourced average was found). It is applied to the tolled distance the router reports, which can be far too long, so treat the figure as a rough estimate.

## Share links

"Create share link" in the planner puts the whole trip, compressed, in the part of the address after `#`, which browsers do not send to servers. No server or account is involved, and the link opens a read-only view.

- A link holds everything in the trip, including notes, reference links and costs. Anyone who has the link can read it.
- Such a link cannot be revoked (one stored on a share server can), and it does not follow later changes to the trip.
- Long trips make long links, and some chat and mail apps cut those off. Export a backup from Trips instead.
- The host must serve `index.html` for `/share`.

## Places along the route

Set `poiUrl` in `config.json` to an [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API) interpreter. The default, `https://overpass-api.de/api/interpreter`, is a shared public server with [usage limits](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html), often busy, and meant for light use: for anything more, run your own or put a caching proxy in front. A search covers at most 500 km of route, as a few requests sent one at a time. Each request returns at most 200 places per category (national parks are counted apart); the app says which lists were cut short, and when part of the route could not be searched.
