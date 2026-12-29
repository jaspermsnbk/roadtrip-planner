# Road Trip Planner

Free, open-source, local-first road trip planner. See [`spec/`](spec/README.md): `spec/product.md` for scope and `spec/architecture.md` for the code layout.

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

Tests use fakes and recorded answers, never live services.

## Self-hosting

The app is a static single-page app. The simplest deployment is any web server over the output of `pnpm build` (`dist/roadtrip-planner/browser`), with `config.json` and the map style edited to point at services you may use. The licenses of the bundled libraries are written to `dist/roadtrip-planner/3rdpartylicenses.txt`, one level above that folder: publish that file with the app (the web image serves it at `/3rdpartylicenses.txt`). [`deploy/compose.yaml`](deploy/compose.yaml) runs everything on one machine instead.

**How far this was tested:** `pnpm build` and `pnpm build:server`, `docker compose config`, and the nginx configuration (with nginx 1.28 on the host, not the 1.30 image) in front of the built app, the server (with a stand-in for routing and search) and `pmtiles serve` with a small Andorra extract, where the map drew; and Photon 1.3.0 with its start script and the Andorra database, on Java 21 on the host. **No image was built and no container was started**, so the Dockerfiles, the compose stack and Valhalla have not been run.

| Service    | What it is                                                                               |
| ---------- | ---------------------------------------------------------------------------------------- |
| `web`      | nginx with the built app; passes `/server/` and `/tiles/` on to the others               |
| `server`   | the [optional server](projects/server/README.md): share links, co-editing, API and proxy |
| `valhalla` | routing ([Valhalla's image](https://github.com/valhalla/valhalla/tree/master/docker))    |
| `photon`   | place search (komoot's release jar; its database is downloaded on first start)           |
| `pmtiles`  | basemap tiles ([go-pmtiles](https://docs.protomaps.com/pmtiles/cli#serve))               |

Places along the route are **not** self-hosted: the server forwards those searches to the public Overpass server (set `POI_URL` to your own).

### Start it

You need Docker with Compose v2 (the `docker compose` command, not the old `docker-compose`) and BuildKit, which Docker's current builder is: the Dockerfiles use features the legacy builder lacks.

The defaults cover Andorra, which is small enough to try things out. The map opens over the United States, so zoom to your region, or search for a place in it.

1. Make the basemap. Pick a current daily build at [maps.protomaps.com/builds](https://maps.protomaps.com/builds/) (old ones are removed) and cut out your region; `--bbox` is west, south, east, north.

   ```bash
   mkdir -p deploy/data
   docker run --rm -v "$PWD/deploy/data:/data" protomaps/go-pmtiles:v1.31.2 \
     extract https://build.protomaps.com/YYYYMMDD.pmtiles /data/basemap.pmtiles \
     --bbox=1.40,42.42,1.80,42.66
   ```

2. Optionally, `cp deploy/.env.example deploy/.env` and edit it.
3. `docker compose -f deploy/compose.yaml up -d --build`
4. Open <http://localhost:8080>. Routing and search answer only once Valhalla has built its tiles and Photon has unpacked its database; watch `docker compose -f deploy/compose.yaml logs -f`. Photon gives up after three failed restarts, so that a broken download is not repeated for ever: fix the cause, then run the `up` command again.

### Another region

- `VALHALLA_TILE_URLS`: an `.osm.pbf` extract, for example from [Geofabrik](https://download.geofabrik.de/). Prefer one that covers your whole area (see below).
- `PHOTON_DB_URL`: a `photon-db-*-1.0-latest.tar.bz2` file for your country or continent from [GraphHopper's downloads](https://download1.graphhopper.com/public/).
- The basemap: run the `extract` command again with another `--bbox`.

For routing, prefer one merged extract to a list of several. If no single download covers your area, merge the files with [`osmium merge`](https://docs.osmcode.org/osmium/latest/osmium-merge.html), set `VALHALLA_TILE_URLS=` (empty) in `deploy/.env`, and put the result in the empty Valhalla volume before starting:

```bash
osmium merge first.osm.pbf second.osm.pbf -o region.osm.pbf
docker compose -f deploy/compose.yaml run --rm --no-deps \
  -v "$PWD/region.osm.pbf:/region.osm.pbf:ro" --entrypoint cp \
  valhalla /region.osm.pbf /custom_files/
```

Valhalla and Photon fetch their data only when their volume is empty. To change region or refresh the data, run `docker compose -f deploy/compose.yaml down`, then `docker volume rm roadtrip_valhalla-data roadtrip_photon-data`, and start again (with a merged extract, copy it in again first). Leave `roadtrip_server-data` alone: it holds the stored trips.

Large regions need a lot of disk, memory and build time. For the whole planet, Photon's [README](https://github.com/komoot/photon#requirements) gives about 95 GB of disk and recommends 64 GB of memory, and the Protomaps basemap is over 100 GB.

### Opening it to others

- The stack listens on `127.0.0.1` only. Read [Exposing it](projects/server/README.md#exposing-it) before changing `WEB_BIND`: there is no built-in sign-in, and stored trips never expire.
- Put a reverse proxy with HTTPS in front, and set `PUBLIC_URL` to the address people use (no trailing slash; the app must be at the root of its host). Browsers install a web app only over HTTPS or on localhost.
- Behind such a second proxy the server sees all visitors as one client for its rate limits. Raise the `RATE_LIMIT_*` settings in `deploy/.env` (they reach the server through `compose.yaml`), or have nginx take the client address from your proxy ([`real_ip`](https://nginx.org/en/docs/http/ngx_http_realip_module.html)) in `deploy/nginx.conf.template`. That file is built into the image, so apply edits with `docker compose -f deploy/compose.yaml up -d --build`.
- To change the app's service addresses, edit `deploy/config.json` or `deploy/map-style.json` and restart `web`.

### Cache headers

If you use another web server, copy what [`deploy/nginx.conf.template`](deploy/nginx.conf.template) does:

- Only files with a content hash in their name (`main-*.js`, `chunk-*.js`, `styles-*.css`, `media/`) may be cached for good (`immutable`).
- Everything else must be revalidated (`Cache-Control: no-cache`): `index.html`, `config.json`, the map style, `maplibre.css`, the `maplibre-gl-*.mjs` worker files, the web manifest and the service worker files (`sw.js`, `ngsw-worker.js`, `ngsw.json`). The service worker fetches `config.json` and the map style from the network first, so edits to them reach installed apps.
- Serve `.mjs` as `text/javascript`, answer unknown paths with `index.html`, and answer missing files with 404.

## Basemap

The bundled `map-style.json` draws raster tiles from `tile.openstreetmap.org`. **It is for development only**: the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) does not allow heavy use, and a deployment should not depend on it. Set `mapStyleUrl` in `config.json` to another MapLibre style.

The compose stack does this with [`deploy/map-style.json`](deploy/map-style.json), a plain style for the [Protomaps basemap](https://docs.protomaps.com/basemaps/layers). The tiles come from your own `pmtiles serve`, but the label fonts are still loaded from `protomaps.github.io`; copy them from [basemaps-assets](https://github.com/protomaps/basemaps-assets) and change `glyphs` to host them too.

With tiles served from the app's own `tiles/` address, as here, people can save the map along a trip's route for use without a network. With any other basemap, only the trips and notes are available offline.

The app cannot read a `.pmtiles` file directly: a style with a `pmtiles://` source needs the PMTiles protocol, which the app does not register yet. That is why the tiles go through `pmtiles serve`, which offers them as ordinary tile addresses.

## Optional server

Short, revocable share links, editing a trip together, a public API and a caching provider proxy: see [`projects/server/README.md`](projects/server/README.md). The app works without it.

## Signing in

The app has no accounts of its own. Behind an authenticating proxy (forward auth), the server can tell the app who is signed in: see [Signed-in user](projects/server/README.md#signed-in-user). The app then has an account page with the name, the account's data, and a "Sign out" link to `signOutUrl` from `config.json` (none by default, and then no link is shown). It asks the server at `shareServerUrl`, only when that is on the app's own origin.

## Editing together

With a share server set (Share → "Share server (optional)", or `shareServerUrl` in `config.json`), "Edit together" puts the open trip on it and gives an invite link. Everyone who opens the link and agrees to join can change the trip; changes reach the others within a few seconds, with a list of who changed what.

- **Anyone who has the invite link can edit the trip**, and read all of it, notes and costs included. Its key cannot be changed: to shut someone out, whoever started the sharing uses "Stop sharing" and shares again.
- Names are what people type; there is no built-in sign-in. What changed is worked out by the server.
- Deleting a trip you are sharing ends the sharing. If the server cannot be reached then, the Trips page keeps a "Stop sharing" button for it.
- A shared trip can be changed in 10,000 editing sessions (each time the app is opened and edits counts as one). After that, export it, import the file and share the new trip.
- Each browser keeps its own copy, which stays after sharing ends. Changes made while the server is unreachable are sent later.
- Changes to different fields merge. Changes to the same field, such as two edits of one note at once, keep one of them.
- The server must be reachable over HTTPS from an HTTPS app, and the app's host must serve `index.html` for `/join`.

## Routing and place search

Both service URLs are set in `config.json` (`routingUrl`, `geocodingUrl`). The optional `coverageUrl` is a GeoJSON file of polygons outlining where routing works, drawn on the planner's map ([map builds](deploy/maps/README.md#coverage-outline) publish one).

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

## Vehicle range

Save a vehicle (mpg and tank size) under "Vehicle and range" to flag legs longer than its range and get points to fill up at. It assumes you start full and fill up only at stops you tick and at those points, suggested at 90% of range. A stop reached nearly empty is marked as the place to fill up; other points are on the route, not known gas stations. Vehicles are saved in this browser only, and are not part of trip files or share links. Choosing or saving a gas vehicle also sets the trip's mpg, except on a co-edited trip: there it changes only when you press "Use … mpg for costs", because everyone editing shares it.

An electric vehicle takes a range, battery size, peak charging power and connectors instead. Charging is assumed to end at 80%, and charge times are estimates that assume a fast charger matching the car's power and an average of 65% of its peak. Chargers come from OpenStreetMap through the places search ("EV chargers" under "Along the way"); listings can be incomplete or out of date. Charging costs are not estimated. Stops ticked for filling up and for charging are remembered separately. The server's public cost API does not know your vehicle: it prices fuel from the trip's mpg, even if you drive an electric vehicle. "A Better Route Planner" links send the stops to that site in the URL; the format is not documented by them and may change.

## Share links

"Create share link" in the planner puts the whole trip, compressed, in the part of the address after `#`, which browsers do not send to servers. No server or account is involved, and the link opens a read-only view.

- A link holds everything in the trip, including notes, reference links and costs. Anyone who has the link can read it.
- Such a link cannot be revoked (one stored on a share server can), and it does not follow later changes to the trip.
- Long trips make long links, and some chat and mail apps cut those off. Export a backup from Trips instead.
- The host must serve `index.html` for `/share`.
- A link holds at most 2 MB of trip data, counted before compression. A share server has its own limit on top: `MAX_BODY_BYTES` (1 MB by default).

## Importing from other maps

On the Trips page, "Import a trip file" takes a backup, a GPX file or a KML file (not KMZ), and always makes a new trip. Google Maps saved lists have no public API and are not read; a map made in Google My Maps can be exported as KML.

- Waypoints (GPX) and placemarks with a point (KML) become stops, with their names, notes and web links. A file with only a route uses its points; one with only a track or line gets stops at its ends, and the route between is worked out again.
- GPX and KML do not carry overnight stops, visit times, costs or trip settings (round trip aside). Use a backup to move a trip without loss.
- Files can be up to 20 MB, with any number of places; each stop keeps at most 1000 links.

## Places along the route

Set `poiUrl` in `config.json` to an [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API) interpreter. The default, `https://overpass-api.de/api/interpreter`, is a shared public server with [usage limits](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html), often busy, and meant for light use: for anything more, run your own or put a caching proxy in front. A search covers at most 500 km of route, as a few requests sent one at a time. Each request returns at most 200 places per category (national parks are counted apart); the app says which lists were cut short, and when part of the route could not be searched.

## License

[MIT](LICENSE). Map data is © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the ODbL, and the services and images above have licenses and usage terms of their own.
