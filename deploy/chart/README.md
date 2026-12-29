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

A release is a git tag `vX.Y.Z` and the images tagged `X.Y.Z`. Keep the chart and all three images on the same release.

1. Read the [release notes](https://github.com/jaspermsnbk/roadtrip-planner/releases) from your version to the new one.
2. [Back up](#backups) the database.
3. Set `web.image.tag`, `server.image.tag` and `photon.image.tag` to the new version and upgrade from that tag:

   ```bash
   git checkout vX.Y.Z
   helm upgrade roadtrip deploy/chart --namespace roadtrip -f my-values.yaml
   ```

   With Argo CD, set `targetRevision: vX.Y.Z` on the chart's source (a tag, not `main`, so that nothing deploys until you say so) and the image tags in your values file, in one commit.

4. Check that the pods are ready and that the app opens, plans a route and lists your trips.

`server`, `valhalla` and `photon` are replaced by stopping the old pod first, so each is briefly down. Volumes are kept, and Valhalla and Photon do not fetch their data again.

To go back, put the old version in the same places. If the older server cannot use the newer database, [restore](#restoring) the backup from step 2.

With `networkPolicy.enabled`, the web and server pods have policies: set `networkPolicy.webFrom` to whatever connects to the web pods, unless that is only k3s's Traefik. Anything else is cut off, including `NodePort` or `LoadBalancer` clients and in-cluster tunnel pods.

`pmtiles.source.extractor` pins its own go-pmtiles version and checksums; update them with `pmtiles.image.tag`.

## Backups

The only data that cannot be fetched again is the server's SQLite database, on the server volume. `helm uninstall` leaves that volume in place, but that does not protect against a failed disk. Copying the `.sqlite` file of a running server is not safe: recent writes are in its `-wal` file. Use `backup.mjs`, which is in the server image from the release that added this section.

A backup holds every stored trip and, with sign-in, whose they are: protect it like the server. Shares and trips deleted or revoked since remain in older backups until those are rotated out.

### Scheduled

```yaml
server:
  backup:
    enabled: true
    schedule: '17 3 * * *' # daily
    keep: 14
    destination:
      nfs: { server: nas.example.com, path: /volume1/roadtrip }
```

`destination` is any [volume](https://kubernetes.io/docs/concepts/storage/volumes/), such as `persistentVolumeClaim: { claimName: ... }`. **You provide it.** A claim from the same disk as the data volume is a second copy, not a backup: use a NAS or another machine. It must be writable by uid 1000; on NFS the chart cannot change the owner, so set it on the NFS server.

The CronJob writes `roadtrip-<UTC time>.sqlite`, checks it, and only then deletes all but the newest `keep`. It runs on the server's node, because the data volume is `ReadWriteOnce`. Run one now, and check that it succeeded:

```bash
kubectl -n roadtrip create job backup-now --from=cronjob/roadtrip-roadtrip-planner-backup
kubectl -n roadtrip wait --for=condition=complete job/backup-now --timeout=5m
kubectl -n roadtrip logs job/backup-now
```

Nothing tells you when a backup fails: look at `kubectl -n roadtrip get jobs` from time to time, or alert on failed jobs.

### By hand

To copy the database to your own machine:

```bash
server=deploy/roadtrip-roadtrip-planner-server
kubectl -n roadtrip exec $server -- node backup.mjs backup /tmp/backup --keep 1
kubectl -n roadtrip exec $server -- sh -c 'cat /tmp/backup/*.sqlite' > roadtrip.sqlite
```

A server older than `backup.mjs` can make the same copy with:

```bash
kubectl -n roadtrip exec $server -- node -e "const { DatabaseSync } = require('node:sqlite'); require('node:fs').rmSync('/tmp/roadtrip.sqlite', { force: true }); new DatabaseSync('/data/roadtrip.sqlite', { readOnly: true }).prepare('VACUUM INTO ?').run('/tmp/roadtrip.sqlite')"
kubectl -n roadtrip exec $server -- cat /tmp/roadtrip.sqlite > roadtrip.sqlite
```

### Restoring

This replaces everything stored with what the backup holds: later trips are lost, and shares revoked since work again. Take the file from the backup destination, then:

```bash
pod=$(kubectl -n roadtrip get pod -l app.kubernetes.io/component=server -o name)
kubectl -n roadtrip exec -i $pod -- sh -c 'cat > /tmp/restore.sqlite' < roadtrip-YYYYMMDDTHHMMSSZ.sqlite
kubectl -n roadtrip exec $pod -- node backup.mjs restore /tmp/restore.sqlite
kubectl -n roadtrip delete $pod
```

The restore checks the file first and saves the current database as `/data/before-restore-<time>.sqlite`; delete that once you are satisfied. The server keeps running until the last command restarts it.

**A new, empty volume** looks healthy: the server creates an empty database, and the CronJob backs that up as a valid backup. After `keep` runs, only empty backups are left. Set `server.stopped: true`, which also suspends the CronJob, and restore as below.

### If the server does not start

With a damaged database the server crash-loops, so there is nothing to `exec` into. Stop it and restore from a pod of its own.

1. Set `server.stopped: true` and upgrade. With Argo CD, commit it to your values file and sync: a `kubectl scale` would be undone by self-heal.
2. Start a pod on the data volume (`kubectl -n roadtrip get pvc` lists the claim). Its image must contain `backup.mjs`: use the release that added this section or a later one, even if your server ran an older one. If your server needs `tolerations` to reach its node, or `imagePullSecrets` for its image, add them to the pod too:

   ```bash
   kubectl -n roadtrip apply -f - <<'EOF'
   apiVersion: v1
   kind: Pod
   metadata:
     name: roadtrip-restore
   spec:
     restartPolicy: Never
     automountServiceAccountToken: false
     securityContext:
       runAsNonRoot: true
       runAsUser: 1000
       runAsGroup: 1000
       fsGroup: 1000
       seccompProfile: { type: RuntimeDefault }
     containers:
       - name: restore
         image: ghcr.io/jaspermsnbk/roadtrip-planner-server:X.Y.Z
         command: [sleep, '3600']
         securityContext:
           allowPrivilegeEscalation: false
           capabilities: { drop: [ALL] }
         volumeMounts: [{ name: data, mountPath: /data }]
     volumes:
       - name: data
         persistentVolumeClaim: { claimName: roadtrip-roadtrip-planner-server }
   EOF
   kubectl -n roadtrip wait --for=condition=Ready pod/roadtrip-restore --timeout=5m
   ```

3. Move the damaged files aside (skip this on an empty or sound database), and restore:

   ```bash
   kubectl -n roadtrip exec -i roadtrip-restore -- sh -c 'cat > /tmp/restore.sqlite' < roadtrip-YYYYMMDDTHHMMSSZ.sqlite
   kubectl -n roadtrip exec roadtrip-restore -- sh -c 'd=/data/damaged-$(date +%s) && mkdir $d && (mv /data/roadtrip.sqlite* $d/ 2>/dev/null || true)'
   kubectl -n roadtrip exec roadtrip-restore -- node backup.mjs restore /tmp/restore.sqlite
   kubectl -n roadtrip delete pod roadtrip-restore
   ```

4. Once the restore has said `Restored`, set `server.stopped: false` again.

## Checking the chart

```bash
for f in deploy/chart/values.yaml deploy/chart/ci/*.yaml; do
  helm lint deploy/chart -f "$f"
  helm template r deploy/chart -f "$f" | kubeconform -strict -summary
done
python3 deploy/chart/ci/check-policies.py # who may reach what, and the sign-in settings; needs PyYAML
```
