# roadtrip-planner Helm chart

The [compose stack](../compose.yaml) on Kubernetes: `web` (nginx with the app, passing `/server/` and `/tiles/` on), the optional `server`, `valhalla`, `photon` and `pmtiles`. The design notes are in the repository; this file is how to run it.

```bash
helm install roadtrip deploy/chart --namespace roadtrip --create-namespace
kubectl -n roadtrip port-forward svc/roadtrip-roadtrip-planner-web 8080:80
```

The defaults cover Andorra, with the server, Valhalla and Photon on, and the app's OpenStreetMap raster style (development and light personal use only, see the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/)). Every setting is described in [`values.yaml`](values.yaml).

## Images

`.github/workflows/images.yaml` publishes `ghcr.io/jaspermsnbk/roadtrip-planner-{web,server,photon}` for amd64 and arm64, tagged `sha-<short commit>`, and `main` from the main branch. A new package on ghcr.io is private: make all three public in their package settings, or set `global.imagePullSecrets`.

The chart's default tag, `main`, moves, and a node that already has it keeps the old image. Pin `web.image.tag`, `server.image.tag` and `photon.image.tag` to a `sha-` tag.

## First start

Valhalla builds its tiles and Photon downloads its database when their volumes are empty; until then their pods are not ready and routing and search fail. Both are allowed an hour (`startupProbe`).

If Valhalla is stopped in the middle of its first build, it may start on the partial tiles afterwards. Delete its volume and let it start again.

## Exposing it

The server has no accounts, and stored trips never expire: limit who can reach the ingress. See [Exposing it](../../projects/server/README.md#exposing-it). Serve it over HTTPS, at the root of its host; browsers install a web app only that way.

Behind an ingress the server sees the ingress as the client. Set `web.realIp.trustedCidrs` to the addresses the ingress connects from, usually the pod network. If the ingress itself only sees node addresses (a `LoadBalancer` service with `externalTrafficPolicy: Cluster`), visitors still share a rate limit: raise `server.config.rateLimit*`.

## Basemap (PMTiles)

```yaml
pmtiles:
  enabled: true
  source:
    mode: extract
    buildUrl: https://build.protomaps.com/YYYYMMDD.pmtiles # a current build
    bbox: '1.40,42.42,1.80,42.66'
```

The app then uses `deploy/map-style.json`. Label fonts still come from `protomaps.github.io` (`web.mapStyle.glyphsUrl`). The extract runs only while the volume has no `basemap.pmtiles`: delete the volume to cut it again.

## Another region

Change `valhalla.tileUrls`, `photon.dbUrl` and, with PMTiles, `pmtiles.source.bbox`; raise the volume sizes and memory limits to match. The data is fetched only into an empty volume, so delete the Valhalla and Photon volumes (scale the deployment to 0 first). Leave the server volume alone: it holds the stored trips.

A whole continent needs far more than the defaults. The whole planet needs about 95 GB of disk for Photon alone, and Photon recommends 64 GB of memory.

## Upgrades

Change the image tags, or the chart, and upgrade. `server`, `valhalla` and `photon` are replaced by stopping the old pod first, so each is briefly down. Back up the server volume before an upgrade.

`pmtiles.source.extractor` pins its own go-pmtiles version and checksums; update them with `pmtiles.image.tag`.

## Backups

The only data that cannot be fetched again is the server's SQLite database, `/data/roadtrip.sqlite`, with its `-wal` file. Copy both while the server is scaled to 0, or snapshot the volume. `helm uninstall` leaves the server's volume in place.

## Checking the chart

```bash
for f in deploy/chart/values.yaml deploy/chart/ci/*.yaml; do
  helm lint deploy/chart -f "$f"
  helm template r deploy/chart -f "$f" | kubeconform -strict -summary
done
```
