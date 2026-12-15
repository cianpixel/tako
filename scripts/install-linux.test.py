import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from contextlib import redirect_stdout

spec = importlib.util.spec_from_file_location("tako_installer", Path(__file__).with_name("install-linux.py"))
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class FakeClient:
    def __init__(self, release, payload):
        self.release, self.payload = release, payload

    def open(self, request, timeout):
        return io.BytesIO(json.dumps(self.release).encode() if request.full_url == installer.RELEASE_API else self.payload)


class InstallTests(unittest.TestCase):
    def release(self, payload=b"verified Hub"):
        version = "1.2.3"
        name = f"Tako-{version}-linux-amd64-hub"
        return {"tag_name": f"v{version}", "assets": [{
            "name": name,
            "browser_download_url": f"https://github.com/cianpixel/tako/releases/download/v{version}/{name}",
            "size": len(payload),
            "digest": "sha256:" + hashlib.sha256(payload).hexdigest(),
        }]}

    def test_download_checks_release_and_integrity(self):
        release = self.release()
        with tempfile.TemporaryDirectory() as directory:
            path, version = installer.download_asset("hub", Path(directory), FakeClient(release, b"verified Hub"))
            self.assertEqual(version, "1.2.3")
            self.assertEqual(path.read_bytes(), b"verified Hub")
            with self.assertRaises(ValueError):
                installer.download_asset("hub", Path(directory), FakeClient(release, b"wrong binary"))
        release["assets"][0]["browser_download_url"] = "https://attacker.example/payload"
        with self.assertRaises(ValueError):
            installer.asset_for_release(release, "hub")
        release = self.release()
        release["prerelease"] = True
        with self.assertRaises(ValueError):
            installer.asset_for_release(release, "hub")

    def test_existing_service_elsewhere_is_not_overwritten(self):
        class Result:
            stdout = "/etc/systemd/system/tako-hub.service"
        class Unit:
            stdout = "ExecStart=/bin/sh /root/other/start.sh"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "new"
            with patch.object(installer, "INSTALL_DIR", root), patch.object(installer.Path, "is_dir", return_value=True), patch.object(installer, "run", side_effect=[Result(), Unit()]):
                with self.assertRaisesRegex(RuntimeError, "different installation path"):
                    installer.install_hub(Path(directory) / "binary", "1.2.3")
                self.assertFalse(root.exists())

    def test_real_hub_bootstrap_prints_password_once(self):
        binary = os.environ.get("TAKO_TEST_HUB_BINARY")
        if not binary:
            self.skipTest("set TAKO_TEST_HUB_BINARY to test administrator bootstrap")
        with tempfile.TemporaryDirectory() as directory:
            command = [str(Path(binary).resolve()), "--init-admin", "--db", str(Path(directory) / "hub.sqlite")]
            first = subprocess.run(command, capture_output=True, text=True, check=True).stdout
            second = subprocess.run(command, capture_output=True, text=True, check=True).stdout
            self.assertIn("Admin Username", first)
            self.assertIn("Admin Password", first)
            self.assertIn("already exists", second)
            self.assertNotIn("Admin Password", second)

    def test_fresh_service_initializes_real_database_before_start(self):
        binary = os.environ.get("TAKO_TEST_HUB_BINARY")
        if not binary:
            self.skipTest("set TAKO_TEST_HUB_BINARY to test fresh service setup")
        binary = Path(binary).resolve()
        version = subprocess.run([str(binary), "--version"], capture_output=True, text=True, check=True).stdout.strip()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "hub"
            service = Path(directory) / "tako-hub.service"
            calls = []
            def fake_run(*args, **kwargs):
                calls.append(args)
                if args[0] == "systemctl":
                    return subprocess.CompletedProcess(args, 0, stdout="")
                return subprocess.run(args, check=True, **kwargs)
            output = io.StringIO()
            with patch.object(installer, "INSTALL_DIR", root), patch.object(installer, "SERVICE", service), patch.object(installer.Path, "is_dir", return_value=True), patch.object(installer, "run", side_effect=fake_run), redirect_stdout(output):
                installer.install_hub(binary, version)
            self.assertIn("Admin Password", output.getvalue())
            self.assertTrue((root / "data" / "hub.sqlite").is_file())
            self.assertIn("Restart=on-failure", service.read_text())
            init_index = next(i for i, args in enumerate(calls) if "--init-admin" in args)
            restart_index = next(i for i, args in enumerate(calls) if args[:2] == ("systemctl", "restart"))
            self.assertLess(init_index, restart_index)

    def test_reinstall_preserves_existing_database_and_start_script(self):
        class Result:
            def __init__(self, stdout=""):
                self.stdout = stdout
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "hub"
            (root / "data").mkdir(parents=True)
            (root / "data" / "hub.sqlite").write_bytes(b"existing database")
            (root / "start.sh").write_text("custom startup")
            (root / "tako-hub").write_bytes(b"old")
            binary = Path(directory) / "download"
            binary.write_bytes(b"new")
            def fake_run(*args, **kwargs):
                if args[:2] == ("systemctl", "show") and "--property=FragmentPath" in args:
                    return Result("/etc/systemd/system/tako-hub.service")
                if args[:2] == ("systemctl", "show") and "--property=ExecStart" in args:
                    return Result(f"ExecStart=/bin/sh {root}/start.sh")
                if args[-1] == "--version":
                    return Result("1.2.3\n")
                if "--init-admin" in args:
                    self.fail("existing service must not reset administrator")
                return Result()
            with patch.object(installer, "INSTALL_DIR", root), patch.object(installer.Path, "is_dir", return_value=True), patch.object(installer, "run", side_effect=fake_run):
                installer.install_hub(binary, "1.2.3")
            self.assertEqual((root / "data" / "hub.sqlite").read_bytes(), b"existing database")
            self.assertEqual((root / "start.sh").read_text(), "custom startup")
            self.assertEqual((root / "tako-hub").read_bytes(), b"new")


if __name__ == "__main__":
    unittest.main()
