# Map builds

`build-maps.sh` builds the Valhalla routing tiles on a machine with more memory than the cluster's
nodes, then copies them into the cluster, with an outline of the area they cover. Photon downloads its own ready-made database, and the chart
cuts the basemap, so neither is built here.

It needs Docker, curl, flock, jq (for the coverage outline) and, to publish, kubectl.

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

## Coverage outline

The app draws the area routing covers on the planner's map. Each build writes
`MAPS_DIR/current/coverage.geojson`: one feature per entry in `REGIONS`, from Geofabrik's
[`index-v1.json`](https://download.geofabrik.de/index-v1.json). These are the simplified outlines
of the extracts, not official borders.

For a local `.pbf` entry, put its outline beside it before the build, as a GeoJSON polygon in a
file of the same name (`home.geojson` or `home.osm.geojson` for `home.osm.pbf`). If any entry has
no outline, there is no file and the app shows none, so that the map never understates the area.
The outline is made once per build: after adding or changing a local GeoJSON file, rebuild with
`--force`.

Publishing puts the file in the `<release>-roadtrip-planner-coverage` ConfigMap, after the Valhalla
pod runs the new tiles; the web pod serves it at `coverage/coverage.geojson` (the app's
`coverageUrl`). If the tiles cannot be published, the old outline stays with the old tiles.

If new tiles are published but their outline cannot be made (no `jq`, or Geofabrik's index cannot be
fetched), the old outline is removed and the map shows none until a later run makes it. If it is made
but cannot be published (the ConfigMap cannot be written, or Valhalla is not ready within 10
minutes), the old one stays until a later run succeeds. With a chart from before this feature, the
outline waits for the upgrade. Changes reach the web pod within a few minutes, without a restart.

## Regions

Change `REGIONS`; the next run rebuilds.

An entry ending in `.pbf` is a local file: give its absolute path, without spaces, and keep it outside
`MAPS_DIR`. The file is copied, not changed. It is never downloaded again, so replace it yourself to
get newer map data; a newer modification time triggers a rebuild.

Photon and the basemap are set separately, in the chart's
`photon.dbUrl` and `pmtiles.source.bbox`.
