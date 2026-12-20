# Road Trip Planner

Free, open-source, local-first road trip planner. See `SPEC.md` for scope and `ARCHITECTURE.md` for the code layout.

## Development

Requires Node 24 and pnpm (and Google Chrome for end-to-end tests).

```bash
pnpm install
pnpm start       # http://localhost:4200
pnpm build       # static SPA in dist/roadtrip-planner/browser
pnpm test        # web app unit tests
pnpm test:core   # core library type-check and tests
pnpm e2e         # Playwright + axe; set E2E_PORT to change the port
```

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

## Share links

"Create share link" in the planner puts the whole trip, compressed, in the part of the address after `#`, which browsers do not send to servers. No server or account is involved, and the link opens a read-only view.

- A link holds everything in the trip, including notes, reference links and costs. Anyone who has the link can read it.
- A link cannot be revoked, and it does not follow later changes to the trip.
- Long trips make long links, and some chat and mail apps cut those off. Export a backup from Trips instead.
- The host must serve `index.html` for `/share`.

## Places along the route

Set `poiUrl` in `config.json` to an [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API) interpreter. The default, `https://overpass-api.de/api/interpreter`, is a shared public server with [usage limits](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html), often busy, and meant for light use: for anything more, run your own or put a caching proxy in front. A search covers at most 500 km of route, as a few requests sent one at a time. Each request returns at most 200 places per category (national parks are counted apart); the app says which lists were cut short, and when part of the route could not be searched.
