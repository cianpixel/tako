#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this installer as root: sudo sh ./install.sh" >&2
  exit 1
fi

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
install_dir=${TAKO_HUB_INSTALL_DIR:-/opt/tako-hub}
service_file=/etc/systemd/system/tako-hub.service

if [ ! -f "$source_dir/tako-hub" ] || [ ! -f "$source_dir/start.sh" ]; then
  echo "tako-hub and start.sh must be beside install.sh" >&2
  exit 1
fi
if ! command -v systemctl >/dev/null 2>&1; then
  echo "systemd is required to install the startup service" >&2
  exit 1
fi

mkdir -p "$install_dir/data"
install -m 755 "$source_dir/tako-hub" "$install_dir/tako-hub"
install -m 755 "$source_dir/start.sh" "$install_dir/start.sh"
if [ ! -e /usr/local/bin/takohub ] && [ ! -L /usr/local/bin/takohub ]; then
  mkdir -p /usr/local/bin
  ln -s "$install_dir/tako-hub" /usr/local/bin/takohub
fi
if [ -f "$source_dir/LICENSE" ]; then
  install -m 644 "$source_dir/LICENSE" "$install_dir/LICENSE"
fi

cat > "$service_file" <<EOF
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
systemctl enable --now tako-hub
echo "Tako Hub installed and started. Check logs with: journalctl -u tako-hub -f"
