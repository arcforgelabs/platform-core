"""Build one public ClawPack. Only the separate approval job may upload it."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "extensions/release/node_modules/.bin/clawhub"
# Directory, existing scoped name suffix and installed OpenClaw ID.
PLUGINS = {
    "fergus": ("openclaw-fergus", "arcforgelabs-fergus"),
    "hubspot": ("openclaw-hubspot", "arcforgelabs-hubspot"),
    "local-browser": ("openclaw-robo-local-browser", "arcforgelabs-robo-local-browser"),
    "maintenance": ("agent-maintenance", "agent-maintenance"),
    "model-instructions": ("model-notes", "model-instructions"),
    "xero": ("openclaw-xero", "arcforgelabs-xero"),
}
REPO = "arcforgelabs/platform-core"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def version(value):
    require(re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", value), "Use a stable version")
    return tuple(map(int, value.split(".")))


def check_update(name, runtime, candidate):
    url = "https://clawhub.ai/api/v1/packages/" + urllib.parse.quote(name, safe="")
    with urllib.request.urlopen(url, timeout=30) as response:
        require(response.geturl() == url, "Unexpected registry redirect")
        detail = json.load(response)
    listing = detail["package"]
    require(detail["owner"]["handle"] == "arcforgelabs" and listing["name"] == name
            and listing["runtimeId"] == runtime and listing["family"] == "code-plugin"
            and not listing.get("isDeprecated"), "Unexpected ClawHub listing")
    latest = listing["latestVersion"]
    require(listing["tags"]["latest"] == latest and version(candidate) > version(latest),
            f"Choose a newer version than {latest}")
    state_url = f"{url}/versions/{candidate}/publication"
    with urllib.request.urlopen(state_url, timeout=30) as response:
        require(response.geturl() == state_url, "Unexpected registry redirect")
        state = json.load(response)
    require(state == dict(name=name, version=candidate, state="absent"),
            "Version already submitted. Check ClawHub before retrying.")


def stage(src, dest, commit):
    # Fergus already verifies SDK, build receipts and input/output hashes.
    if src.name == "fergus":
        subprocess.run(["python3", "-BI", "scripts/stage-release.py", "--output", dest],
                       cwd=src, check=True)
        return
    manifest = json.loads((src / "package.json").read_text())
    tracked = set(git("ls-files", "--", str(src.relative_to(ROOT))).splitlines())
    hashes = {}
    for item in ["package.json", *manifest["files"]]:
        if item == "PROVENANCE.json":
            continue
        path = src / item
        require(path.resolve() == path and path.is_relative_to(src) and path.exists(),
                f"Invalid package path {item}")
        for file in sorted(path.rglob("*")) if path.is_dir() else [path]:
            require(not file.is_symlink(), "Unexpected symlink")
            if file.is_dir():
                continue
            relative = file.relative_to(src)
            built = src.name == "hubspot" and relative.parts[0] == "lib"
            if not built and file.relative_to(ROOT).as_posix() not in tracked:
                continue
            target = dest / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(file, target)
            hashes[relative.as_posix()] = digest(target.read_bytes())
    (dest / "PROVENANCE.json").write_text(json.dumps({
        "sourceCommit": commit, "sourcePath": f"extensions/{src.name}", "files": hashes,
    }, indent=2) + "\n")


def verify(archive, plugin, commit):
    files = {}
    with tarfile.open(archive, "r:gz") as tar:
        total = 0
        for member in tar:
            path = member.name.removeprefix("package/")
            total += member.size
            require(member.isfile() and member.name.startswith("package/") and
                    not set(path.split("/")) & {"", ".", "..", "node_modules", "profile-pack",
                        ".git", "oauth-app.json", ".env", "ACCOUNT.md", "private-profiles"} and
                    chr(92) not in path and path not in files and total <= 50 * 1024**2,
                    "Unexpected archive member")
            data = tar.extractfile(member).read()
            require(not re.search(rb"-----BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[a-zA-Z0-9]{30,}", data),
                    "Credential marker in package")
            if path != "assets/icon.png":
                data.decode("utf-8")
                require(b"\x00" not in data, "Unexpected binary")
            files[path] = data
    proof = json.loads(files.pop("PROVENANCE.json"))
    directory = f"extensions/{plugin}"
    require(proof["sourceCommit"] == commit and proof["sourcePath"] == directory
            and proof["files"] == {k: digest(v) for k, v in files.items()}, "Package differs from receipt")
    package = json.loads(files["package.json"])
    manifest = json.loads(files["openclaw.plugin.json"])
    suffix, runtime = PLUGINS[plugin]
    require(package["name"] == "@arcforgelabs/" + suffix and manifest["id"] == runtime
            and package["version"] == manifest["version"] and package["repository"]["directory"] == directory
            and package["repository"]["url"] == f"https://github.com/{REPO}.git", "Wrong package identity")
    require(package["description"].strip() and package["description"] == manifest["description"],
            "Use the same description in both manifests")
    version(package["version"])
    entries = package["openclaw"]["extensions"]
    require(entries and all(e.removeprefix("./") in files for e in entries), "Missing entry point")
    require(digest(files["assets/icon.png"]) == "1facdd69e26ae23f829875d14461cfbf55faac30ad3f3cf8f35ca6ea8bf0675f",
            "Wrong plugin icon")
    return package["name"], runtime, package["version"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plugin", choices=PLUGINS)
    parser.add_argument("output", type=Path)
    parser.add_argument("--update", action="store_true", help="Require a newer version on the existing listing")
    args = parser.parse_args()
    src = ROOT / "extensions" / args.plugin
    output = args.output.resolve()
    commit = git("rev-parse", "HEAD")
    require(not git("status", "--porcelain", "--", str(src)), "Commit source changes first")
    output.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / "stage"
        stage(src, folder, commit)
        subprocess.run([CLI, "package", "pack", folder, "--pack-destination", output], check=True)
    archive, = output.glob("*.tgz")
    name, runtime, number = verify(archive, args.plugin, commit)
    if args.update:
        check_update(name, runtime, number)
    subprocess.run([CLI, "package", "publish", archive, "--dry-run",
                    "--source-repo", REPO, "--source-commit", commit, "--source-ref", "refs/heads/main",
                    "--source-path", f"extensions/{args.plugin}", "--json"], check=True)
    sha = digest(archive.read_bytes())
    print(name, number, sha)
    if "GITHUB_OUTPUT" in os.environ:
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            print(f"sha={sha}\nversion={number}", file=out)
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
            print(f"### {name} {number}\n\nCommit `{commit}`\n\nClawPack SHA-256 `{sha}`", file=out)


if __name__ == "__main__":
    main()
