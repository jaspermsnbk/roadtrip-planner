# T37 Show routing coverage on the map (F20)
- Draw the outline of the area covered by the route tiles that Valhalla is currently serving, so users can see where routing works.
- `deploy/maps/build-maps.sh` writes `coverage.geojson` with each build: one feature per entry in `REGIONS`, taken from Geofabrik's `index-v1.json`. These are the simplified extract outlines, not official borders.
- For a local `.pbf` entry, use an optional GeoJSON file of the same name beside it. If any region has no outline, produce no coverage file, so that the map never understates the area.
- Publishing updates the outline only after the new tiles are in place. A failed publish leaves the old outline with the old tiles. An outline that could not be updated is retried on the next run.
- Suggested delivery: the script puts the file in a ConfigMap, which the web pod mounts (optional) and serves. Check the size against the 1 MiB ConfigMap limit.
- The app reads it from an optional `coverageUrl` in `config.json`. Without it, or if it cannot be loaded or parsed, the map works as before and shows no outline.
- The outline is visible on both map styles, does not block clicks on the map, and is explained in text, not by colour alone.
- Out of scope: coverage for tiles built in the cluster from `valhalla.tileUrls` and for the compose stack, and rejecting stops outside the outline.
- Tests: outline generation from a recorded index (several regions, a local file, a missing outline), publish order, and the app with and without `coverageUrl`.
