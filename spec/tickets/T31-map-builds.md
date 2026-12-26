# T31 Off-cluster map builds (F20)
- `deploy/maps/build-maps.sh` builds Valhalla tiles for a list of Geofabrik regions on a larger machine, from cron, and copies them into the cluster.
- Chart option `valhalla.prebuilt` and `values-pi.yaml`.
- Still to do: a real US build (time and memory), publishing to the cluster, serving on arm64.
