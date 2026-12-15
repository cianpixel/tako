#!/bin/sh
set -eu

auto=0
case "${1:-auto}" in
  auto)
    auto=1
    if [ -z "${SSH_CONNECTION:-}" ] && [ -z "${SSH_TTY:-}" ] && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
      kind=desktop
    else
      kind=server
    fi
    ;;
  hub|desktop|server) kind=$1 ;;
  *) echo "Usage: sh install.sh [hub|desktop|server]" >&2; exit 1 ;;
esac
if [ "$kind" != server ] && [ "$(id -u)" -ne 0 ]; then
  if [ "$auto" -eq 1 ] && [ "$kind" = desktop ] && command -v sudo >/dev/null 2>&1; then
    echo "Desktop detected. Administrator access is needed to install the package."
    exec sudo sh "$0" desktop
  fi
  echo "Run the $kind installer with sudo." >&2
  exit 1
fi
[ "$(uname -m)" = x86_64 ] || { echo "Tako releases require Linux amd64." >&2; exit 1; }
command -v curl >/dev/null 2>&1 || { echo "curl is required." >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required." >&2; exit 1; }
if ! command -v jq >/dev/null 2>&1; then
  command -v apt-get >/dev/null 2>&1 || { echo "Install jq and try again." >&2; exit 1; }
  if [ "$(id -u)" -eq 0 ]; then
    apt-get update
    apt-get install -y jq
  else
    command -v sudo >/dev/null 2>&1 || { echo "Install jq and try again." >&2; exit 1; }
    sudo apt-get update
    sudo apt-get install -y jq
  fi
fi

temp_dir=$(mktemp -d)
chmod 755 "$temp_dir"
target=''
backup=''
staged=''
changed=0
cleanup() {
  status=$?
  trap - 0
  if [ "$status" -ne 0 ] && [ "$changed" -eq 1 ] && [ -n "$backup" ] && [ -f "$backup" ]; then
    mv -f "$backup" "$target"
    systemctl restart tako-hub.service || true
    echo "Restored the previous Hub binary." >&2
  fi
  if [ -n "$staged" ]; then rm -f "$staged"; fi
  rm -rf "$temp_dir"
  exit "$status"
}
trap cleanup 0

echo "Checking the latest Tako release..."
curl -fsSL --proto '=https' --proto-redir '=https' -H 'Accept: application/vnd.github+json' -H 'User-Agent: Tako-installer' \
  https://api.github.com/repos/cianpixel/tako/releases/latest -o "$temp_dir/release.json"
tag=$(jq -er 'if .draft or .prerelease then error("not a stable release") else .tag_name end' "$temp_dir/release.json")
printf '%s\n' "$tag" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || { echo "Invalid release version." >&2; exit 1; }
version=${tag#v}
case "$kind" in
  hub) name="Tako-$version-linux-amd64-hub" ;;
  desktop) name="Tako-$version-linux-amd64.deb" ;;
  server) name="Tako-$version-linux-amd64-server.tar.gz" ;;
esac
asset_url=$(jq -er --arg name "$name" '[.assets[] | select(.name == $name)] | if length == 1 then .[0].browser_download_url else error("asset missing") end' "$temp_dir/release.json")
digest=$(jq -er --arg name "$name" '[.assets[] | select(.name == $name)] | if length == 1 then .[0].digest else error("asset missing") end' "$temp_dir/release.json")
size=$(jq -er --arg name "$name" '[.assets[] | select(.name == $name)] | if length == 1 then .[0].size else error("asset missing") end' "$temp_dir/release.json")
expected_url="https://github.com/cianpixel/tako/releases/download/$tag/$name"
[ "$asset_url" = "$expected_url" ] || { echo "Invalid release download URL." >&2; exit 1; }
printf '%s\n' "$digest" | grep -Eq '^sha256:[0-9a-fA-F]{64}$' || { echo "Release SHA-256 is missing." >&2; exit 1; }
case "$size" in ''|*[!0-9]*) echo "Invalid release size." >&2; exit 1 ;; esac
[ "$size" -gt 0 ] && [ "$size" -le 1073741824 ] || { echo "Invalid release size." >&2; exit 1; }
file="$temp_dir/$name"
echo "Downloading Tako $version..."
curl -fsSL --proto '=https' --proto-redir '=https' --max-filesize "$size" -H 'User-Agent: Tako-installer' "$asset_url" -o "$file"
[ "$(wc -c < "$file" | tr -d ' ')" = "$size" ] || { echo "Download size mismatch." >&2; exit 1; }
actual=$(sha256sum "$file" | cut -d ' ' -f 1)
expected=$(printf '%s' "${digest#sha256:}" | tr 'A-F' 'a-f')
[ "$actual" = "$expected" ] || { echo "Download SHA-256 mismatch." >&2; exit 1; }

if [ "$kind" = desktop ]; then
  command -v apt-get >/dev/null 2>&1 || { echo "Ubuntu with apt is required." >&2; exit 1; }
  chmod 644 "$file"
  apt-get update
  apt-get install -y "$file"
  echo "Tako $version installed. Open it from the application menu or run tako."
  exit 0
fi

if [ "$kind" = server ]; then
  command -v tar >/dev/null 2>&1 || { echo "tar is required." >&2; exit 1; }
  [ -n "${HOME:-}" ] || { echo "HOME is required to install the server." >&2; exit 1; }
  install_dir="$HOME/.local/bin"
  mkdir -p "$install_dir"
  staged=$(mktemp "$install_dir/.tako.XXXXXX")
  tar -xOzf "$file" tako > "$staged"
  chmod 755 "$staged"
  [ "$("$staged" --version)" = "tako $version (linux/amd64)" ] || { echo "Downloaded Tako version mismatch." >&2; exit 1; }
  mv -f "$staged" "$install_dir/tako"
  echo "Tako $version installed at $install_dir/tako."
  case ":${PATH:-}:" in
    *":$install_dir:"*) echo "Run: tako" ;;
    *) echo "Run: $install_dir/tako"; echo 'To use tako in this shell: export PATH="$HOME/.local/bin:$PATH"' ;;
  esac
  echo "To run in the foreground under a service manager: tako serve"
  exit 0
fi

command -v systemctl >/dev/null 2>&1 || { echo "systemd is required." >&2; exit 1; }
fragment=$(systemctl show tako-hub.service --property=FragmentPath --value) || { echo "A running systemd service manager is required." >&2; exit 1; }
install_dir=${TAKO_HUB_INSTALL_DIR:-/opt/tako-hub}
service_dir=${TAKO_HUB_SERVICE_DIR:-/etc/systemd/system}
case "$install_dir" in /*) ;; *) echo "Hub installation path must be absolute." >&2; exit 1 ;; esac
if [ -n "$fragment" ]; then
  unit=$(systemctl show tako-hub.service --property=ExecStart --value)
  case "$unit" in *"$install_dir/start.sh"*) ;; *) echo "Existing Hub service uses another path; migrate it manually." >&2; exit 1 ;; esac
fi
mkdir -p "$install_dir/data"
chmod 755 "$file"
[ "$("$file" --version)" = "$version" ] || { echo "Downloaded Hub version mismatch." >&2; exit 1; }
target="$install_dir/tako-hub"
if [ -f "$target" ]; then
  backup="$temp_dir/previous-hub"
  cp -p "$target" "$backup"
fi
staged=$(mktemp "$install_dir/.tako-hub.XXXXXX")
cp "$file" "$staged"
chmod 755 "$staged"
mv -f "$staged" "$target"
changed=1
if [ ! -f "$install_dir/start.sh" ]; then
  cat > "$install_dir/start.sh" <<'EOF'
#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p data
exec ./tako-hub --listen "${TAKO_HUB_LISTEN:-0.0.0.0:8088}" --db "${TAKO_HUB_DB:-./data/hub.sqlite}"
EOF
  chmod 755 "$install_dir/start.sh"
fi
if [ -z "$fragment" ]; then
  "$target" --init-admin --db "$install_dir/data/hub.sqlite"
  cat > "$service_dir/tako-hub.service" <<EOF
[Unit]
Description=Tako Hub
After=network.target

[Service]
Type=simple
WorkingDirectory=$install_dir
ExecStart=/bin/sh $install_dir/start.sh
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
else
  echo "Existing Hub service found. Its database and administrator password are unchanged."
fi
systemctl enable tako-hub.service
systemctl restart tako-hub.service
systemctl is-active --quiet tako-hub.service
command_dir=${TAKO_HUB_COMMAND_DIR:-/usr/local/bin}
if [ ! -e "$command_dir/takohub" ] && [ ! -L "$command_dir/takohub" ]; then
  mkdir -p "$command_dir"
  ln -s "$target" "$command_dir/takohub"
fi
echo "Tako Hub is running on port 8088 by default."
echo "Status: takohub service status    Logs: journalctl -u tako-hub -f"
echo "For remote access, configure an HTTPS reverse proxy with WebSocket support."
