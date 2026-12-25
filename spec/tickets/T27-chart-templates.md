# T27 Helm chart templates (F20)
Write the templates listed in `spec/design/helm-chart.md` for web, server, valhalla, photon and ingress; pmtiles templates can follow.
- Replace nginx's Docker resolver `127.0.0.11`; leave out the `/server/` and `/tiles/` blocks when those components are disabled.
- Add a `mapStyleUrl` value that matches what the compose stack serves.
- `Recreate` strategy for server, valhalla and photon; `fsGroup: 1000` for the server volume.
- Long startup probes for first-boot builds; explicit image tags.
- Behind an ingress and nginx all visitors share one rate limit: raise `RATE_LIMIT_*` or set nginx `real_ip`.
- Gate: `helm lint` passes, and `helm template | kubeconform` passes for minimal and full values.
