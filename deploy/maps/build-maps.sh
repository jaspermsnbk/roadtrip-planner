#!/usr/bin/env bash
# Builds Valhalla routing tiles on this machine and copies them into the cluster.
# Safe to run often: it builds only when the tiles are old or REGIONS changed, and publishes only
# what the cluster has not had yet. Beside the tiles it publishes the outline of the area they cover.
# See README.md.
#
# Usage: build-maps.sh [--force]
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
config=${MAPS_CONFIG:-$here/maps.env}
[[ -f $config ]] || { echo "No $config: copy maps.env.example" >&2; exit 1; }
# shellcheck source=maps.env.example
. "$config"

: "${REGIONS:?set REGIONS in $config}"
: "${MAPS_DIR:=$HOME/roadtrip-maps}"
: "${MAX_AGE_DAYS:=30}"
: "${BUILD_THREADS:=8}"
: "${BUILD_MEMORY:=24g}"
: "${KUBE_CONTEXT:=}"
: "${KUBE_NAMESPACE:=roadtrip}"
# Keep in step with valhalla.image.tag in ../chart/values.yaml.
: "${VALHALLA_IMAGE:=ghcr.io/valhalla/valhalla-scripted:3.9.3}"

downloads=$MAPS_DIR/downloads
work=$MAPS_DIR/work
out=$MAPS_DIR/current
# The tar goes last: its arrival is what tells a waiting pod that everything is there.
files=(valhalla.json admins.sqlite timezones.sqlite default_speeds.json valhalla_tiles.tar)

log() { echo "$(date -Is) $*"; }
took() { local s=$((SECONDS - $1)); echo "$((s / 3600))h $((s % 3600 / 60))m $((s % 60))s"; }
size() { du -sh "$1" | cut -f1; }
free() { df -h --output=avail "$MAPS_DIR" | tail -1 | tr -d ' '; }

current_step="starting"
step() { current_step=$1; log "== $1"; }

heartbeat_pid=
stop_heartbeat() {
  [[ -z $heartbeat_pid ]] || { kill "$heartbeat_pid" 2>/dev/null; wait "$heartbeat_pid" 2>/dev/null; } || true
  heartbeat_pid=
}

# Runs a noisy command with its output in the detail log, and reports once a minute that it is alive.
quietly() {
  local started=$SECONDS status=0
  log "full output: $detail"
  if [[ ${VERBOSE:-} == 1 ]]; then
    "$@" 2>&1 | tee -a "$detail"
    return
  fi
  (
    trap 'kill "$nap" 2>/dev/null; exit' TERM
    while :; do
      sleep 60 &
      nap=$!
      wait "$nap"
      log "  still running ($(took "$started"), $(free) free): $(tail -n1 "$detail" |
        sed 's/\x1b\[[0-9;]*m//g' | cut -c1-160)"
    done
  ) 9>&- &
  heartbeat_pid=$!
  "$@" >>"$detail" 2>&1 || status=$?
  stop_heartbeat
  if ((status != 0)); then
    log "command failed with exit code $status; last lines of $detail:"
    tail -n 30 "$detail"
    ((status != 137)) || log "exit 137 usually means out of memory: lower BUILD_THREADS"
  fi
  return "$status"
}

finish() {
  local status=$?
  stop_heartbeat
  ((status == 0)) || log "FAILED during: $current_step (exit code $status)"
}

mkdir -p "$downloads"
exec 9>"$MAPS_DIR/lock"
flock -n 9 || { log "another run is in progress"; exit 0; }
trap finish EXIT
mkdir -p "$MAPS_DIR/logs"
# One file per run that does work; the newest ten are kept.
detail=$MAPS_DIR/logs/$(date +%Y%m%d-%H%M%S).log

# Sets build_reason; fails when the current tiles are still good.
needs_build() {
  if [[ ${1:-} == --force ]]; then build_reason="--force was given"; return 0; fi
  if [[ ! -f $out/built ]]; then build_reason="there is no previous build"; return 0; fi
  if [[ $(cat "$out/regions") != "$REGIONS" ]]; then build_reason="REGIONS changed"; return 0; fi
  local region
  for region in $REGIONS; do
    if [[ $region == *.pbf && $region -nt $out/built ]]; then
      build_reason="$region is newer than the last build"
      return 0
    fi
  done
  age_days=$((($(date +%s) - $(cat "$out/built")) / 86400))
  build_reason="the last build is $age_days days old"
  ((age_days >= MAX_AGE_DAYS))
}

# Fails before anything is deleted if a local file cannot be used.
check_local() {
  local region
  for region in $REGIONS; do
    [[ $region == *.pbf ]] || continue
    [[ $region == /* && -f $region && -r $region ]] ||
      { log "not a readable file with an absolute path: $region"; exit 1; }
    case $(realpath "$region") in
      "$(realpath -m "$work")"/* | "$(realpath -m "$downloads")"/* | "$(realpath -m "$out")"/*)
        log "$region is in a folder the build empties: move it elsewhere"; exit 1 ;;
    esac
  done
}

download() {
  local region=$1 name url
  name=${region##*/}-latest.osm.pbf
  url=https://download.geofabrik.de/$region-latest.osm.pbf
  log "downloading $url"
  # A progress bar for someone watching; nothing extra in a cron log.
  local progress=-sS
  [[ ! -t 2 ]] || progress=--progress-bar
  curl -fL "$progress" --retry 3 --connect-timeout 30 --speed-limit 10000 --speed-time 300 \
    -o "$downloads/$name" "$url"
  log "downloaded $(size "$downloads/$name"), verifying checksum"
  local expected actual
  expected=$(curl -fsSL --retry 3 --max-time 60 "$url.md5" | cut -d' ' -f1)
  actual=$(md5sum "$downloads/$name" | cut -d' ' -f1)
  [[ $expected == "$actual" ]] || { log "checksum mismatch for $name"; exit 1; }
}

build() {
  local region name pbfs=() started=$SECONDS
  step "checking inputs"
  check_local
  rm -rf "$work" "$downloads"
  mkdir -p "$work" "$downloads"
  log "$(free) free in $MAPS_DIR"
  step "1/4 getting map data for: $REGIONS"
  for region in $REGIONS; do
    # Numbered, so that two files with the same name do not collide.
    name=${#pbfs[@]}.osm.pbf
    if [[ $region == *.pbf ]]; then
      log "copying local file $region ($(size "$region"))"
      cp "$region" "$downloads/$name"
    else
      download "$region"
      mv "$downloads/${region##*/}-latest.osm.pbf" "$downloads/$name"
    fi
    pbfs+=("$name")
  done

  if ((${#pbfs[@]} == 1)); then
    step "2/4 one extract, nothing to merge"
    mv "$downloads/${pbfs[0]}" "$work/region.osm.pbf"
  else
    step "2/4 merging ${#pbfs[@]} extracts"
    quietly docker run --rm --network host -v "$downloads:/in:ro" -v "$work:/out" debian:trixie-slim sh -c '
      set -e
      apt-get update -qq
      apt-get install -qq -y --no-install-recommends osmium-tool >/dev/null
      cd /in && osmium merge "$@" -o /out/region.osm.pbf
      chown "$0" /out/region.osm.pbf' "$(id -u):$(id -g)" "${pbfs[@]}"
  fi

  step "3/4 building tiles from $(size "$work/region.osm.pbf") (threads: $BUILD_THREADS, memory cap: $BUILD_MEMORY)"
  quietly docker run --rm --network host --user "$(id -u):$(id -g)" \
    --memory "$BUILD_MEMORY" \
    -e server_threads="$BUILD_THREADS" -e serve_tiles=False -e tile_urls= \
    -e build_admins=True -e build_time_zones=True -e build_elevation=False \
    -v "$work:/custom_files" "$VALHALLA_IMAGE"

  step "4/4 checking and saving the result"
  local f
  for f in valhalla.json admins.sqlite timezones.sqlite valhalla_tiles.tar; do
    [[ -s $work/$f ]] || { log "build did not produce $f"; exit 1; }
  done

  # Replace the previous build only now that this one is complete.
  rm -rf "$out"
  mkdir -p "$out"
  for f in "${files[@]}"; do
    [[ ! -f $work/$f ]] || mv "$work/$f" "$out/"
  done
  echo "$REGIONS" >"$out/regions"
  date +%s >"$out/built"
  rm -rf "$work" "$downloads"
  log "build finished in $(took "$started"): $(size "$out") in $out"
}

# Writes coverage.geojson beside the tiles: one feature per region of that build, from Geofabrik's
# index, or from the GeoJSON file beside a local extract. These are simplified extract outlines, not
# official borders. If any region has no outline there is no file, so the map never understates the
# area. "outline-done" marks the answer as final; without it the next run tries again.
make_outline() {
  local region regions name index="" file candidate feature features="" tmp=$out/coverage.tmp
  command -v jq >/dev/null || { log "no coverage outline yet: install jq"; return 0; }
  # Every line: REGIONS may span several, and the build splits it on all whitespace.
  regions=$(<"$out/regions")
  # Polygons of any GeoJSON document, rounded to about 10 m to keep the file small.
  local polygons='def polygons:
    if .type == "FeatureCollection" then .features[] | polygons
    elif .type == "Feature" then .geometry | polygons
    elif .type == "GeometryCollection" then .geometries[] | polygons
    elif .type == "Polygon" then .coordinates
    elif .type == "MultiPolygon" then .coordinates[]
    else error("not a polygon") end;'
  local shape='[polygons | (.. | numbers) |= ((. * 10000 | round) / 10000)]
    | if length == 0 then error("no polygons") else . end
    | {type: "Feature", properties: {name: $name}, geometry: {type: "MultiPolygon", coordinates: .}}'

  for region in $regions; do
    if [[ $region == *.pbf ]]; then
      name=${region##*/}
      name=${name%.pbf}
      name=${name%.osm}
      file=
      for candidate in "${region%.pbf}.geojson" "${region%.osm.pbf}.geojson"; do
        [[ -f $candidate ]] && { file=$candidate; break; }
      done
      if [[ -z $file ]] ||
        ! feature=$(jq -ce --arg name "$name" "$polygons $shape" "$file"); then
        log "no coverage outline: no usable GeoJSON file beside $region"
        touch "$out/outline-done"
        return 0
      fi
    else
      if [[ -z $index ]]; then
        index=$MAPS_DIR/geofabrik-index.json
        if ! curl -fsSL --retry 3 --connect-timeout 30 --max-time 120 -o "$index" \
          https://download.geofabrik.de/index-v1.json || ! jq -e '.features' "$index" >/dev/null; then
          log "no coverage outline yet: could not get Geofabrik's index, will try on the next run"
          rm -f "$index"
          return 0
        fi
      fi
      # The index has north-america/us as .../north-america/us/us-latest.osm.pbf: drop the repeat.
      if ! feature=$(jq -ce --arg name "$region" "$polygons"'
        def key: ltrimstr("https://download.geofabrik.de/") | rtrimstr("-latest.osm.pbf") | split("/")
          | if length > 1 and .[-1] == .[-2] then .[:-1] else . end | join("/");
        first(.features[] | select((.properties.urls.pbf // "" | key) == $name)) | .geometry
        | '"$shape" "$index"); then
        log "no coverage outline: Geofabrik's index has none for $region"
        rm -f "$index"
        touch "$out/outline-done"
        return 0
      fi
    fi
    features+=$feature$'\n'
  done
  [[ -z $index ]] || rm -f "$index"

  jq -cs '{type: "FeatureCollection", features: .}' <<<"$features" >"$tmp"
  # A ConfigMap holds at most 1 MiB.
  if (($(wc -c <"$tmp") > 1000000)); then
    log "no coverage outline: it is too large for a ConfigMap"
    rm -f "$tmp"
  else
    mv "$tmp" "$out/coverage.geojson"
  fi
  touch "$out/outline-done"
}

kube() { kubectl --context "$KUBE_CONTEXT" -n "$KUBE_NAMESPACE" "$@"; }

publish() {
  local selector=app.kubernetes.io/component=valhalla pod container f
  local started=$SECONDS
  step "publish 1/4 finding the Valhalla pod in $KUBE_CONTEXT, namespace $KUBE_NAMESPACE"
  pod=$(kube get pods -l "$selector" --field-selector=status.phase!=Failed \
    -o jsonpath='{.items[0].metadata.name}')
  # A pod with an empty volume is still in the init container that waits for tiles.
  container=valhalla
  if [[ -n $(kube get pod "$pod" \
    -o jsonpath='{.status.initContainerStatuses[?(@.name=="wait-for-tiles")].state.running}') ]]; then
    container=wait-for-tiles
  fi

  step "publish 2/4 copying $(size "$out") to $pod ($container)"
  local present=()
  for f in "${files[@]}"; do
    [[ ! -f $out/$f ]] || present+=("$f")
  done
  kube exec "$pod" -c "$container" -- sh -c 'rm -rf /custom_files/next && mkdir /custom_files/next'
  tar -C "$out" -cf - "${present[@]}" |
    kube exec -i "$pod" -c "$container" -- tar -C /custom_files/next -xf -
  step "publish 3/4 verifying checksums in the pod"
  (cd "$out" && sha256sum "${present[@]}") |
    kube exec -i "$pod" -c "$container" -- sh -c 'cd /custom_files/next && sha256sum -c -'

  step "publish 4/4 swapping in the new tiles"
  # A rename leaves the running server's open tar intact until it restarts.
  kube exec "$pod" -c "$container" -- sh -c \
    'cd /custom_files/next && for f in "$@"; do mv -f "$f" "../$f"; done && rmdir ../next' \
    sh "${present[@]}"

  if [[ $container == valhalla ]]; then
    local deployment
    deployment=$(kube get deployment -l "$selector" -o name)
    log "restarting $deployment"
    kube rollout restart "$deployment"
  fi
  cp "$out/built" "$MAPS_DIR/published"
  log "published in $(took "$started")"
}

# Puts the outline of the published tiles where the web pod reads it. Only called once those tiles
# are in place; whatever fails here is tried again on the next run.
publish_outline() {
  local built marker want name deployment file=
  built=$(cat "$out/built")
  marker=$(cat "$MAPS_DIR/published-outline" 2>/dev/null) || marker=
  if [[ -f $out/outline-done ]]; then
    want="$built none"
    if [[ -f $out/coverage.geojson ]]; then
      file=$out/coverage.geojson
      want="$built $(sha256sum <"$file" | cut -d' ' -f1)"
    fi
    [[ $want != "$marker" ]] || return 0
  else
    # No outline for these tiles yet: the one of an earlier build must not stay beside them.
    [[ $marker != "$built "* ]] || return 0
    want="$built pending"
  fi

  step "publishing the coverage outline"
  # The chart names the ConfigMap; a chart without the volume has nowhere to show it.
  name=$(kube get deployment -l app.kubernetes.io/component=web \
    -o jsonpath='{.items[0].spec.template.spec.volumes[?(@.name=="coverage")].configMap.name}')
  if [[ -z $name ]]; then
    log "the web deployment has no coverage volume (older chart?): outline not published"
    return 0
  fi
  if [[ -n $file ]]; then
    # Wait until the server runs the new tiles.
    deployment=$(kube get deployment -l app.kubernetes.io/component=valhalla -o name)
    kube rollout status "$deployment" --timeout=10m
    # Server-side: a client-side apply stores a copy in an annotation, limited to 256 KiB.
    kube create configmap "$name" --from-file=coverage.geojson="$file" --dry-run=client -o yaml |
      kube apply --server-side --force-conflicts --field-manager=build-maps -f -
  else
    log "no outline for these tiles: removing the published one, if any"
    kube delete configmap "$name" --ignore-not-found
  fi
  echo "$want" >"$MAPS_DIR/published-outline"
}

if needs_build "${1:-}"; then
  log "building because $build_reason"
  build
else
  log "no build needed: $build_reason (rebuild at $MAX_AGE_DAYS)"
fi

[[ -f $out/outline-done ]] || make_outline

if [[ -z $KUBE_CONTEXT ]]; then
  log "KUBE_CONTEXT is empty: not publishing"
else
  if ! cmp -s "$out/built" "$MAPS_DIR/published"; then
    publish
  else
    log "the cluster already has this build: nothing to publish"
  fi
  publish_outline
fi
# Names are timestamps, so the glob is oldest first.
logs=("$MAPS_DIR"/logs/*.log)
[[ ! -e ${logs[0]} ]] || ((${#logs[@]} <= 10)) || rm -f "${logs[@]:0:${#logs[@]}-10}"
