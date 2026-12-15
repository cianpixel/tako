#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

version=$(node -p 'require("./package.json").version')
case "$version" in *[!0-9.]*|'') echo 'Invalid version' >&2; exit 1;; esac
test "$(go env GOOS)/$(go env GOARCH)" = linux/amd64 || { echo 'Build on Linux amd64' >&2; exit 1; }
test -x output/linux-desktop/tako || { echo 'Build the desktop first: pnpm build:desktop:linux' >&2; exit 1; }
command -v dpkg-deb >/dev/null || { echo 'dpkg-deb is required' >&2; exit 1; }

mkdir -p dist
stage=$(mktemp -d "${TMPDIR:-/tmp}/tako-linux-package.XXXXXX")
trap 'rm -rf "$stage"' EXIT HUP INT TERM

mkdir -p "$stage/deb/DEBIAN" "$stage/deb/usr/bin" \
  "$stage/deb/usr/share/applications" "$stage/deb/usr/share/icons/hicolor/1024x1024/apps" \
  "$stage/deb/usr/share/doc/tako" "$stage/cli"
go run ./tools/deps notices --output "$stage/notices" --desktop
install -m 755 output/linux-desktop/tako "$stage/deb/usr/bin/tako"
install -m 644 apps/desktop/build/appicon.png "$stage/deb/usr/share/icons/hicolor/1024x1024/apps/tako.png"
install -m 644 LICENSE "$stage/deb/usr/share/doc/tako/copyright"
cp -R "$stage/notices" "$stage/deb/usr/share/doc/tako/notices"
cat > "$stage/deb/DEBIAN/control" <<EOF
Package: tako
Version: $version
Section: utils
Priority: optional
Architecture: amd64
Maintainer: Tako contributors <noreply@github.com>
Depends: libc6 (>= 2.39), libgtk-4-1, libwebkitgtk-6.0-4, xdg-utils
Description: Terminal-first AI workspace
 Desktop workspace for terminals and coding agents.
EOF
cat > "$stage/deb/usr/share/applications/tako.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Tako
Comment=Terminal-first AI workspace
Exec=/usr/bin/tako
Icon=tako
Terminal=false
Categories=Development;Utility;
EOF
dpkg-deb --root-owner-group --build "$stage/deb" "dist/Tako-${version}-linux-amd64.deb"

CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags '-s -w' -o "$stage/cli/tako-cli" ./cmd/tako
install -m 644 LICENSE docs/ubuntu.md "$stage/cli/"
cp -R "$stage/notices" "$stage/cli/notices"
tar -C "$stage/cli" -czf "dist/Tako-${version}-linux-amd64-cli.tar.gz" tako-cli LICENSE ubuntu.md notices
echo "Built Linux desktop .deb and headless CLI archive in dist/"
