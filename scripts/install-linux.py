#!/usr/bin/env python3
"""Install a verified Tako GitHub release on Ubuntu amd64."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request

RELEASE_API = "https://api.github.com/repos/cianpixel/tako/releases/latest"
INSTALL_DIR = Path("/opt/tako-hub")
SERVICE = Path("/etc/systemd/system/tako-hub.service")


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        url = urllib.parse.urlparse(newurl)
        host = url.hostname or ""
        if url.scheme != "https" or not (
            host == "github.com" or host.endswith(".github.com") or host.endswith(".githubusercontent.com")
        ):
            raise ValueError("Untrusted download redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def opener():
    return urllib.request.build_opener(SafeRedirect())


def asset_for_release(release, kind):
    tag = release.get("tag_name", "")
    if release.get("draft") or release.get("prerelease") or not re.fullmatch(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", tag):
        raise ValueError("The latest GitHub release is not a stable version")
    version = tag[1:]
    suffix = "linux-amd64-hub" if kind == "hub" else "linux-amd64.deb"
    name = f"Tako-{version}-{suffix}"
    asset = next((item for item in release.get("assets", []) if item.get("name") == name), None)
    if not asset:
        raise ValueError(f"The latest release does not include {name}")
    url = urllib.parse.urlparse(asset.get("browser_download_url", ""))
    expected_path = f"/cianpixel/tako/releases/download/{tag}/{name}"
    digest = asset.get("digest") or ""
    size = asset.get("size")
    if (url.scheme != "https" or url.netloc != "github.com" or url.path != expected_path
            or url.query or url.fragment or not re.fullmatch(r"sha256:[0-9a-fA-F]{64}", digest)
            or not isinstance(size, int) or isinstance(size, bool) or size <= 0 or size > 1024 * 1024 * 1024):
        raise ValueError("The release asset has no valid SHA-256, size, or download URL")
    return asset, version


def download_asset(kind, directory, client=None):
    client = client or opener()
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "Tako-installer"}
    with client.open(urllib.request.Request(RELEASE_API, headers=headers), timeout=30) as response:
        release = json.loads(response.read(1024 * 1024))
    asset, version = asset_for_release(release, kind)
    path = directory / asset["name"]
    digest = hashlib.sha256()
    received = 0
    with client.open(urllib.request.Request(asset["browser_download_url"], headers={"User-Agent": "Tako-installer"}), timeout=120) as response, path.open("wb") as output:
        while True:
            chunk = response.read(128 * 1024)
            if not chunk:
                break
            received += len(chunk)
            if received > asset["size"]:
                raise ValueError("Download exceeds the published size")
            digest.update(chunk)
            output.write(chunk)
    if received != asset["size"] or digest.hexdigest() != asset["digest"][7:].lower():
        raise ValueError("Download failed SHA-256 or size verification")
    return path, version


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def install_hub(binary, version):
    if not Path("/run/systemd/system").is_dir():
        raise RuntimeError("Hub installation requires a running systemd service manager")
    fragment = run("systemctl", "show", "tako-hub.service", "--property=FragmentPath", "--value", capture_output=True, text=True).stdout.strip()
    existing = bool(fragment)
    if existing:
        unit = run("systemctl", "show", "tako-hub.service", "--property=ExecStart", "--value", capture_output=True, text=True).stdout
        if str(INSTALL_DIR / "start.sh") not in unit:
            raise RuntimeError("An existing tako-hub service uses a different installation path; migrate it manually")
    INSTALL_DIR.mkdir(parents=True, exist_ok=True)
    (INSTALL_DIR / "data").mkdir(mode=0o700, exist_ok=True)
    staged = INSTALL_DIR / ".tako-hub-install"
    backup = INSTALL_DIR / ".tako-hub-previous"
    target = INSTALL_DIR / "tako-hub"
    try:
        shutil.copyfile(binary, staged)
        staged.chmod(0o755)
        result = run(str(staged), "--version", capture_output=True, text=True)
        if result.stdout.strip() != version:
            raise ValueError("Downloaded Hub reports a different version")
        if target.exists():
            shutil.copy2(target, backup)
        os.replace(staged, target)
        start = INSTALL_DIR / "start.sh"
        if not start.exists():
            start.write_text('#!/bin/sh\nset -eu\ncd "$(dirname "$0")"\nmkdir -p data\nexec ./tako-hub --listen "${TAKO_HUB_LISTEN:-0.0.0.0:8088}" --db "${TAKO_HUB_DB:-./data/hub.sqlite}"\n')
            start.chmod(0o755)
        if not existing:
            # Initialize before systemd starts, so the one-time password is not written to the journal.
            result = run(str(target), "--init-admin", "--db", str(INSTALL_DIR / "data/hub.sqlite"), capture_output=True, text=True)
            print(result.stdout, end="", flush=True)
            SERVICE.write_text(f"[Unit]\nDescription=Tako Hub\nAfter=network.target\n\n[Service]\nType=simple\nWorkingDirectory={INSTALL_DIR}\nExecStart=/bin/sh {start}\nRestart=on-failure\nRestartSec=5\n\n[Install]\nWantedBy=multi-user.target\n")
            run("systemctl", "daemon-reload")
        else:
            print("Existing Hub service found. Its database and administrator password are unchanged.", flush=True)
        run("systemctl", "enable", "tako-hub.service")
        run("systemctl", "restart", "tako-hub.service")
        run("systemctl", "is-active", "--quiet", "tako-hub.service")
        print("\nTako Hub is running on port 8088 by default.")
        print("Status: systemctl status tako-hub    Logs: journalctl -u tako-hub -f")
        print("For remote access, configure an HTTPS reverse proxy with WebSocket support.")
    except Exception:
        if backup.exists():
            os.replace(backup, target)
            subprocess.run(["systemctl", "restart", "tako-hub.service"], check=False)
            print("Restored the previous Hub binary.", file=sys.stderr)
        raise
    finally:
        staged.unlink(missing_ok=True)
        backup.unlink(missing_ok=True)


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in ("hub", "desktop"):
        raise ValueError("Usage: install-linux.py hub|desktop")
    if os.geteuid() != 0:
        raise RuntimeError("Run with sudo")
    if os.uname().machine not in ("x86_64", "amd64"):
        raise RuntimeError("The published packages require Linux amd64")
    kind = sys.argv[1]
    if kind == "desktop" and not Path("/usr/bin/apt-get").exists():
        raise RuntimeError("Desktop installation requires Ubuntu with apt")
    with tempfile.TemporaryDirectory(prefix="tako-install-") as tmp:
        directory = Path(tmp)
        directory.chmod(0o755)
        print(f"Downloading the latest Tako {kind} release…", flush=True)
        binary, version = download_asset(kind, directory)
        binary.chmod(0o644)
        if kind == "hub":
            install_hub(binary, version)
        else:
            run("apt-get", "update")
            run("apt-get", "install", "-y", str(binary))
            print(f"Tako {version} installed. Open Tako from the application menu or run tako.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"Installation failed: {error}", file=sys.stderr)
        sys.exit(1)
