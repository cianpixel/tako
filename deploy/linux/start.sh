#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p data
chmod +x ./tako-hub
exec ./tako-hub \
  --listen "${TAKO_HUB_LISTEN:-0.0.0.0:8088}" \
  --db "${TAKO_HUB_DB:-./data/hub.sqlite}"
