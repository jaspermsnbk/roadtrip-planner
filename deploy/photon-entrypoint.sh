#!/bin/sh
# Downloads the search database on first start, then serves it.
set -eu

data=${PHOTON_DATA_DIR:-/photon/data}
if [ ! -d "$data/photon_data" ]; then
  : "${PHOTON_DB_URL:?set PHOTON_DB_URL to a photon-db-*.tar.bz2 address}"
  # Unpacked aside and moved into place, so that an interrupted start is not taken for a database.
  work="$data/download"
  rm -rf "$work"
  mkdir -p "$work"
  echo "Downloading $PHOTON_DB_URL"
  curl -fSL --retry 3 --connect-timeout 30 -o "$work/db.tar.bz2" "$PHOTON_DB_URL"
  # GraphHopper publishes an MD5 beside each file.
  sum=$(curl -fsSL --max-time 60 "$PHOTON_DB_URL.md5")
  echo "${sum%% *}  $work/db.tar.bz2" | md5sum -c -
  tar -xjf "$work/db.tar.bz2" -C "$work"
  mv "$work/photon_data" "$data/photon_data"
  rm -rf "$work"
fi

# JAVA_OPTS is split into words on purpose.
# shellcheck disable=SC2086
exec java ${JAVA_OPTS:-} -jar /photon/photon.jar serve -data-dir "$data" -listen-ip 0.0.0.0
