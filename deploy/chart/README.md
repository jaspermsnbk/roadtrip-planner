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

With `valhalla.prebuilt`, the web pod also serves the outline of the covered area that
[`build-maps.sh`](../maps/README.md#coverage-outline) publishes, and the app draws it on the map.
Tiles built in the cluster from `valhalla.tileUrls` have no outline.

## Exposing it

The server does no sign-in of its own, and stored trips never expire: limit who can reach the ingress, for example with [sign-in at the proxy](#signing-in). See [Exposing it](../../projects/server/README.md#exposing-it). Serve it over HTTPS, at the root of its host; browsers install a web app only that way.

Behind an ingress the server sees the ingress as the client. Set `web.realIp.trustedCidrs` to the addresses the ingress connects from, usually the pod network. If the ingress itself only sees node addresses (a `LoadBalancer` service with `externalTrafficPolicy: Cluster`), visitors still share a rate limit: raise `server.config.rateLimit*`.

## Signing in

A proxy in front of the app can sign people in (forward auth) and tell the server who they are in request headers. The server believes those headers, so read [Signed-in user](../../projects/server/README.md#signed-in-user) first, including what tinyauth sends: only its OAuth and OpenID Connect logins have a `Remote-Sub`. Everything here is off by default.

With k3s's Traefik and a tinyauth already running in the cluster (change its address to match yours), create the middleware in the release's namespace:

```yaml
apiVersion: traefik.io/v1alpha1
kind: Middleware
metadata:
  name: tinyauth
  namespace: roadtrip
spec:
  forwardAuth:
    address: http://tinyauth.tinyauth.svc.cluster.local:3000/api/auth/traefik
    # Traefik removes the client's copy of each header listed here, also when tinyauth sends none.
    # List every header named in server.authHeaders.
    authResponseHeaders: [Remote-Sub, Remote-Name, Remote-Email]
```

and set:

```yaml
ingress:
  enabled: true
  className: traefik
  annotations:
    traefik.ingress.kubernetes.io/router.middlewares: roadtrip-tinyauth@kubernetescrd # <namespace>-<name>
server:
  authHeaders:
    sub: Remote-Sub
    name: Remote-Name
    email: Remote-Email
web:
  config:
    signOutUrl: https://auth.example.com/logout
networkPolicy:
  enabled: true
```

Add the `ingress.hosts` and `ingress.tls` of your own, and serve it over HTTPS. In tinyauth, limit who can sign in with `TINYAUTH_OAUTH_WHITELIST`: without it, any account at the OAuth provider can.

### What has to hold

- **The proxy overwrites the identity headers on every route to the app.** The web pod's nginx passes a client's headers on to the server. Every Ingress, IngressRoute or other route to the web service needs the middleware, also for paths that need no sign-in. With another proxy it must remove or overwrite the headers itself, also when it has no value for them. Caddy's `forward_auth` did not from 2.10.0 to 2.11.1 ([CVE-2026-30851](https://github.com/caddyserver/caddy/security/advisories/GHSA-7r4p-vjf4-gxv4)).
- **Nothing else reaches the web or server pods**, since any pod that can is able to forge `Remote-Sub`. That is what `networkPolicy.enabled` is for, and it works only if the cluster's network plugin enforces NetworkPolicy. k3s does unless started with `--disable-network-policy`; plain flannel does not. Keep `web.service.type` at `ClusterIP`.

With the policies on, only the web pods reach the server, and only `networkPolicy.webFrom` reaches the web pods. The default is k3s's Traefik (pods labelled `app.kubernetes.io/name: traefik` in `kube-system`). For an ingress controller elsewhere, set it, or the app cannot be reached through the ingress:

```yaml
networkPolicy:
  webFrom:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: ingress-nginx
      podSelector:
        matchLabels:
          app.kubernetes.io/name: ingress-nginx
```

Pod selectors do not match an ingress controller on the host network: list the addresses it connects from as `ipBlock` peers instead. From another node these may be addresses of the network plugin, not the node's own.

The policies do not stop someone who may `exec` into or port-forward to these pods, or create pods carrying the labels they allow. A pod's own node can always connect to it, so trust host-network pods too. Other NetworkPolicies that select these pods add to what is allowed.

Check after installing: both of these must fail.

```bash
kubectl -n roadtrip run probe --rm -it --restart=Never --image=busybox -- wget -T 5 -qO- http://roadtrip-roadtrip-planner-server:8787/health
kubectl -n roadtrip run probe --rm -it --restart=Never --image=busybox -- wget -T 5 -qO- http://roadtrip-roadtrip-planner-web/
```

### Programs that are not browsers

The chart makes no exception for the [public API](../../projects/server/README.md): `/server/` is behind the same sign-in as the app. So people opening a share or co-editing link must be able to sign in, and with only OAuth logins, scripts and other programs cannot use the API through the ingress. This is **not** so with local or LDAP users in tinyauth, which accepts their name and password as HTTP Basic auth (but refuses local users with TOTP). A request has one `Authorization` header, so such a program cannot also send the API's `Bearer` token: it cannot make the calls that need one, such as deleting a trip or share.

If you add a route that skips sign-in, for the API or anything else, it must still remove the identity headers (in Traefik, a `headers` middleware that sets each in `customRequestHeaders` to `""`).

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

With `networkPolicy.enabled`, the web and server pods now have policies too: set `networkPolicy.webFrom` to whatever connects to the web pods, unless that is only k3s's Traefik. Anything else is cut off, including `NodePort` or `LoadBalancer` clients and in-cluster tunnel pods.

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
python3 deploy/chart/ci/check-policies.py # who may reach what, and the sign-in settings; needs PyYAML
```
