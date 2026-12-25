# Helm Chart Brainstorm & Design

This document captures the initial design for a deployable Helm chart in `deploy/chart/` that brings the `deploy/compose.yaml` self-hosting stack to Kubernetes.

## Goals

- **Mirror the project's modularity**: Every backend component (`server`, `valhalla`, `photon`, `pmtiles`) is optional. A user should be able to deploy:
  1. **Static SPA only** (`web` only, pointing `config.json` at external services)
  2. **SPA + Server** (`web` + `server`, pointing at external Valhalla/Photon/Overpass)
  3. **Full self-hosted stack** (`web` + `server` + `valhalla` + `photon` + `pmtiles`)
- **Zero image rebuilds for config**: `config.json`, `map-style.json`, and `nginx.conf` come from ConfigMaps derived from `values.yaml`.
- **Safe defaults for stateful singletons**: SQLite (`server`) and heavy first-boot data builders (`valhalla`, `photon`) must not corrupt data during upgrades or get killed by premature liveness probes.
- **Ready for v2**: Account for upcoming WebSocket traffic on `server` (T16 real-time co-editing).

---

## Component Mapping (Compose → Kubernetes)

| Component  | K8s Workload | Replicas | Strategy | Storage (PVC) | Port | Health Check |
| ---------- | ------------ | -------- | -------- | ------------- | ---- | ------------ |
| `web`      | Deployment   | `>= 1`   | RollingUpdate | None (ConfigMaps only) | 80 | `GET /` |
| `server`   | Deployment   | **1** (SQLite + in-memory cache/rate limits) | **Recreate** | `RWO` at `/data` | 8787 | `GET /health` |
| `valhalla` | Deployment (or StatefulSet) | 1 | **Recreate** | `RWO` at `/custom_files` | 8002 | `GET /status` (+ long `startupProbe`) |
| `photon`   | Deployment (or StatefulSet) | 1 | **Recreate** | `RWO` at `/photon/data` | 2322 | `GET /status` (+ long `startupProbe`) |
| `pmtiles`  | Deployment   | `>= 1` (with `ROX` or bucket) / 1 (with `RWO`) | RollingUpdate / Recreate | `RWO`/`ROX` at `/data` or remote bucket | 8080 | TCP `:8080` or `GET /basemap.json` |

---

## Proposed Chart Layout

```text
deploy/chart/
├── Chart.yaml
├── values.yaml
├── values.schema.json          # (later) JSON Schema validation for helm install/upgrade
├── DESIGN.md                   # This brainstorm doc
├── README.md                   # (later) Install, region sizing, upgrades, backups
└── templates/
    ├── _helpers.tpl
    ├── NOTES.txt
    ├── configmap-web.yaml      # config.json, map-style.json, k8s nginx.conf
    ├── deployment-web.yaml
    ├── service-web.yaml
    ├── deployment-server.yaml
    ├── service-server.yaml
    ├── pvc-server.yaml
    ├── deployment-valhalla.yaml
    ├── service-valhalla.yaml
    ├── pvc-valhalla.yaml
    ├── deployment-photon.yaml
    ├── service-photon.yaml
    ├── pvc-photon.yaml
    ├── deployment-pmtiles.yaml
    ├── service-pmtiles.yaml
    ├── pvc-pmtiles.yaml
    ├── ingress.yaml            # Optional Ingress (TLS, /server, /tiles, /)
    └── networkpolicy.yaml      # Optional isolation for internal services
```

---

## Key Design Decisions & Open Questions

### 1. Edge Routing: Nginx Reverse Proxy vs. Kubernetes Ingress
`deploy/nginx.conf.template` currently hardcodes Docker's DNS (`resolver 127.0.0.11`) and service names (`server:8787`, `pmtiles:8080`).

- **Option A — Keep `web` nginx proxying `/server/` and `/tiles/`** (rendered via ConfigMap using Helm-templated service FQDNs and optional `clusterDns` resolver):
  - *Pros*: Works out of the box with `kubectl port-forward`, `NodePort`, `LoadBalancer`, **or** a simple single-backend `Ingress` (no controller-specific rewrite annotations needed).
  - *Cons*: Extra network hop through `web` for API and tile traffic.
- **Option B — Route `/server/` and `/tiles/` directly in `Ingress`**:
  - *Pros*: No extra hop; native Ingress path routing.
  - *Cons*: Path-rewriting annotations differ across ingress controllers (`ingress-nginx`, Traefik, Cilium, Gateway API), and `kubectl port-forward svc/web` wouldn't route `/server/` or `/tiles/`.
- **Proposal**: Default to **Option A** (templated `nginx.conf` in a ConfigMap, using Kubernetes service names directly without `127.0.0.11`, plus WebSocket `Upgrade`/`Connection` headers on `/server/` for future co-editing). Optionally allow `ingress.routeDirectly: true` later if users want Ingress-level splitting.

### 2. Provisioning `basemap.pmtiles` for `pmtiles`
In Docker Compose, the user manually runs `go-pmtiles extract` into `./deploy/data`. In Kubernetes, there are three main ways to feed `go-pmtiles serve`:

1. **InitContainer extract into a PVC** (`pmtiles.source.mode: extract`): An `initContainer` running `protomaps/go-pmtiles` checks if `/data/basemap.pmtiles` exists; if not, it runs `pmtiles extract <buildUrl> /data/basemap.pmtiles --bbox=...`.
2. **Pre-populated / Existing PVC** (`pmtiles.persistence.existingClaim`): User populates a volume via a Job or external pipeline.
3. **Remote bucket** (`pmtiles.source.mode: remote`): `go-pmtiles serve` natively supports `s3://`, `gs://`, `azblob://`, and `https://` URLs with zero PVC needed.

- **Question**: Should we support all three modes in `values.yaml` (defaulting to `extract` with Andorra bbox for easy out-of-the-box testing, or `existingClaim`)?

### 3. First-Boot Data Build for Valhalla & Photon
- Both `valhalla` (building routing tiles from `.osm.pbf`) and `photon` (downloading + unpacking `tar.bz2` DB) do heavy work on first start when their PVC is empty.
- For small regions (Andorra), this takes ~1–2 minutes. For continents/planet, it can take hours and tens of GBs of RAM/disk.
- **Proposal**:
  - Use a generous `startupProbe` (configurable `failureThreshold` & `periodSeconds`, e.g. up to 30–60 min default or user-tunable) so `livenessProbe` never kills a tile build mid-flight.
  - Keep `strategy.type: Recreate` so two pods never mount the same `RWO` PVC simultaneously.
  - Document region sizing profiles (e.g., `small` / Andorra, `country`, `continent`) as comments or separate example values files (`values-small.yaml`, `values-country.yaml`).

### 4. Container Images
Currently `web`, `server`, and `photon` are built from local Dockerfiles (`deploy/*.Dockerfile`) and not yet published to a registry.
- **Question**: What default registry/image naming should `values.yaml` use (e.g., `ghcr.io/<owner>/roadtrip-planner-{web,server,photon}`), and should we plan a CI workflow to publish them alongside chart releases?

### 5. Security & Non-Root Execution
- `server.Dockerfile` already runs as `USER node` (uid 1000) on port 8787.
- `web.Dockerfile` uses `nginx:1.30-alpine` on port 80 (starts as root). Switching to `nginxinc/nginx-unprivileged` on port 8080 (or keeping `nginx:1.30-alpine` with documented securityContext) is worth deciding.
- `server` stores unencrypted trips with no accounts and no expiration: `README.md` / `NOTES.txt` should warn users before exposing `Ingress` publicly, and suggest `ingress` auth annotations or `NetworkPolicy`.

### 6. Observability & Testing the Chart
- `helm lint` and `helm template` in CI (once templates are written).
- Optional `values.schema.json` to catch typos (e.g., invalid `replicas > 1` on `server` with SQLite).
- Optional `PodDisruptionBudget` for `web` when `replicas > 1`.
- Optional `Gateway API` (`HTTPRoute`) support alongside `Ingress`?
