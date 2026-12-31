"""Refresh plugin development dependencies together, without changing host contracts."""

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parent
PLUGINS = ("bitwarden", "connector", "fergus", "flow", "hubspot", "xero")


def refresh(directory, version, npm):
    manifest = directory / "package.json"
    package = json.loads(manifest.read_bytes())
    peer = package["peerDependencies"]["openclaw"]
    floor = re.fullmatch(r">=(\d+\.\d+\.\d+)", peer)
    if not floor or tuple(map(int, version.split("."))) < tuple(map(int, floor[1].split("."))):
        raise ValueError(f"{directory.name} requires OpenClaw {peer}")

    package["devDependencies"]["openclaw"] = version
    build = package["openclaw"]["build"]
    build["openclawVersion"] = version
    if "pluginSdkVersion" in build:
        build["pluginSdkVersion"] = version

    # Resolve outside the checkout. Only write changes once every plugin succeeds.
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "package.json"
        lock = Path(tmp) / "package-lock.json"
        source.write_bytes((json.dumps(package, indent=2, ensure_ascii=False) + "\n").encode())
        shutil.copyfile(directory / lock.name, lock)
        subprocess.run([npm, "update", "--package-lock-only", "--ignore-scripts",
                        "--no-audit", "--no-fund"], cwd=tmp, check=True)
        packages = json.loads(lock.read_bytes())["packages"]
        if packages["node_modules/openclaw"]["version"] != version:
            raise ValueError(f"Unexpected OpenClaw version for {directory.name}")
        return {manifest: source.read_bytes(), directory / lock.name: lock.read_bytes()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", help="exact stable OpenClaw version")
    args = parser.parse_args()
    if not re.fullmatch(r"(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}", args.version):
        parser.error("pass an exact stable version, such as 2026.12.24")
    npm = shutil.which("npm")
    if not npm:
        parser.error("npm is required")
    updates = {}
    for plugin in PLUGINS:
        print(f"Refreshing {plugin}", flush=True)
        updates.update(refresh(ROOT / plugin, args.version, npm))
    for path, content in updates.items():
        path.write_bytes(content)
