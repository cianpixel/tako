#!/bin/sh
set -eu
cd "$(dirname "$0")"
: "${SERVER_PORT:?Set SERVER_PORT to the port assigned by Botkeep}"
mkdir -p data
chmod +x ./tako-hub
exec ./tako-hub --listen "0.0.0.0:${SERVER_PORT}" --db ./data/hub.sqlite
