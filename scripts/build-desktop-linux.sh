#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
pnpm build:ui
mkdir -p output/linux-desktop
(
  cd apps/desktop
  CGO_ENABLED=1 go build -tags production -trimpath -ldflags '-s -w' -o ../../output/linux-desktop/tako .
)
echo "Built output/linux-desktop/tako"
