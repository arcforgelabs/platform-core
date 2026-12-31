"""One release version for the Xero connector: the plugin package's version."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[4]
SCRIPTS = ROOT / "extensions/xero/connector/scripts"
sys.path.insert(0, str(SCRIPTS))
import xero_mcp  # noqa: E402
import xero_mcp_local  # noqa: E402
import xero_version  # noqa: E402
import xero_workflows_mcp  # noqa: E402

PLUGIN = ROOT / "extensions/xero"


class ReleaseVersionTests(unittest.TestCase):
    def test_every_component_reports_the_package_version(self):
        version = json.loads((PLUGIN / "package.json").read_text())["version"]
        self.assertRegex(version, xero_version.RELEASE_VERSION_PATTERN, "YYYY.M.PATCH[-N|-beta.N]")
        self.assertEqual(xero_version.release_version(), version)
        self.assertEqual(xero_mcp.SERVER_VERSION, version)
        self.assertEqual(xero_workflows_mcp.SERVER_VERSION, version)
        self.assertEqual(xero_mcp.health_payload()["version"], version)
        for manifest in ("openclaw.plugin.json", "plugin.json", ".codex-plugin/plugin.json"):
            self.assertEqual(json.loads((PLUGIN / manifest).read_text())["version"], version, manifest)

    def test_upstream_official_server_pin_has_one_home(self):
        self.assertEqual(xero_mcp_local.DEFAULT_PACKAGE, xero_version.OFFICIAL_PACKAGE)
        self.assertEqual(xero_mcp_local.DEFAULT_VERSION, xero_version.OFFICIAL_PACKAGE_VERSION)
        self.assertEqual(xero_mcp.health_payload()["official_package"], xero_version.official_package_spec())

    def test_no_component_hard_codes_its_own_version(self):
        for script in ("xero_mcp.py", "xero_workflows_mcp.py", "xero_mcp_local.py"):
            text = (SCRIPTS / script).read_text()
            self.assertNotRegex(text, r'SERVER_VERSION\s*=\s*"', script)
            self.assertNotRegex(text, r'"clientInfo":\s*\{[^}]*"version":\s*"\d', script)

    def test_installed_plugin_layout_reads_its_own_package(self):
        # An installed plugin is <root>/package.json + <root>/connector/...
        with tempfile.TemporaryDirectory() as tmp:
            scripts = Path(tmp) / "connector" / "scripts"
            scripts.mkdir(parents=True)
            shutil.copy2(SCRIPTS / "xero_version.py", scripts / "xero_version.py")
            (Path(tmp) / "package.json").write_text(json.dumps({"name": xero_version.PACKAGE_NAME, "version": "2026.11.2"}))
            out = subprocess.check_output(
                [sys.executable, "-c", "import xero_version; print(xero_version.release_version())"], cwd=scripts, text=True
            )
            self.assertEqual(out.strip(), "2026.11.2")
            (Path(tmp) / "package.json").unlink()
            out = subprocess.check_output(
                [sys.executable, "-c", "import xero_version; print(xero_version.release_version())"], cwd=scripts, text=True
            )
            self.assertEqual(out.strip(), "0.0.0-unversioned", "never a made-up number")

    def test_version_pattern(self):
        good = ["2026.10.0", "2026.10.1", "2026.1.12", "2026.10.1-1", "2026.10.1-beta.2"]
        bad = ["0.4.1", "2026.10.01", "2026.13.1", "2026.010.1", "2026.10.1.1", "2026.10.1-rc1"]
        for v in good:
            self.assertRegex(v, xero_version.RELEASE_VERSION_PATTERN)
        for v in bad:
            self.assertNotRegex(v, xero_version.RELEASE_VERSION_PATTERN)


if __name__ == "__main__":
    unittest.main()
