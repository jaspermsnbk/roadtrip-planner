# Map builds

`build-maps.sh` builds the Valhalla routing tiles on a machine with more memory than the cluster's
nodes, then copies them into the cluster. Photon downloads its own ready-made database, and the chart
cuts the basemap, so neither is built here.

It needs Docker, curl, flock and, to publish, kubectl.

```bash
cp deploy/maps/maps.env.example deploy/maps/maps.env   # then edit it
deploy/maps/build-maps.sh          # builds if due, publishes if the cluster lacks the build
deploy/maps/build-maps.sh --force  # rebuild now
```

## Logs

The script prints each step, and every minute during a long one a line showing that it is still
running. The full output of the merge and the build goes to `MAPS_DIR/logs/`. To see it on screen as
well, run with `VERBOSE=1`. With the cron lines below, follow a run with
`tail -f ~/roadtrip-maps.log`.

## Cron

The machine does not have to stay on. Run the script after each boot and every six hours; it does nothing
until a build or a publish is due. With `crontab -e`:

```cron
@reboot     sleep 300 && /path/to/repo/deploy/maps/build-maps.sh >> $HOME/roadtrip-maps.log 2>&1
0 */6 * * * /path/to/repo/deploy/maps/build-maps.sh >> $HOME/roadtrip-maps.log 2>&1
```

The user running it must be able to use Docker without `sudo`.

## Cluster

Install the chart with `valhalla.prebuilt: true` in your own values file, with a `valhalla.persistence.size` large enough for the tiles.
The Valhalla pod then waits, without building anything, until the first publish. Set `KUBE_CONTEXT`
in `maps.env`.

An update needs room in the volume for the old and new tiles at once. Routing is briefly down while
the pod restarts.

## Regions

Change `REGIONS`; the next run rebuilds.

An entry ending in `.pbf` is a local file: give its absolute path, without spaces, and keep it outside
`MAPS_DIR`. The file is copied, not changed. It is never downloaded again, so replace it yourself to
get newer map data; a newer modification time triggers a rebuild.

Photon and the basemap are set separately, in the chart's
`photon.dbUrl` and `pmtiles.source.bbox`.

## Measured

One build of all of North America (a local 19.6 GB `.osm.pbf`, Valhalla 3.9.3), on 2026-12-28:

- Machine: x86_64, 20 threads, 30 GiB of RAM; `BUILD_THREADS=8`, `BUILD_MEMORY=20g`.
- Time: 1 h 18 min for one local extract, so no map download or merge (Valhalla still fetched its
  timezone polygons and default speeds).
- Result: 25.2 GB in `MAPS_DIR/current`, of which `valhalla_tiles.tar` is 25.1 GB. An update holds
  two copies in the volume, about 50 GB.
- Memory: it finished within the cap (Docker also lets a capped container swap). The peak was not
  recorded, nor was the peak disk use.
- Serving: published to a 100Gi volume and served on an arm64 node with a 4Gi limit. About 16 hours
  later the pod had not restarted and used 712 MiB at idle, and a 230 km route from Seattle to
  Vancouver took 1.3 s through `kubectl port-forward`.
