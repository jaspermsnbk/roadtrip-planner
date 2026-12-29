# T31 Off-cluster map builds (F20)
- `deploy/maps/build-maps.sh` builds Valhalla tiles for a list of Geofabrik regions on a larger machine, from cron, and copies them into the cluster.
- Chart option `valhalla.prebuilt`.
- Verified on 2026-12-28 with a real North America build, which includes the US (figures in
  [`deploy/maps/README.md`](../../deploy/maps/README.md#measured)): built in 1 h 18 min, 25.2 GB,
  published to the cluster, served on arm64.
- Not verified: peak memory and disk use; publish duration; a first publish into a pod that is still
  waiting for tiles; an unattended cron rebuild that replaces an older build; a continent-long route
  within the pod's memory limit.
