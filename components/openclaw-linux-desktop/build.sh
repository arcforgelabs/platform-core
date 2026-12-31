#!/usr/bin/env bash
set -euo pipefail

component=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
platform=$(git -C "$component" rev-parse --show-toplevel)
platform_commit=$(git -C "$platform" rev-parse HEAD)
git -C "$platform" diff --quiet "$platform_commit" -- components/openclaw-linux-desktop .github/workflows/openclaw-linux-desktop.yml ||
  { echo "Commit the desktop build inputs before making a release candidate." >&2; exit 1; }
version=$(jq -er '.version | select(test("^[0-9]+\\.[0-9]+\\.[0-9]+-arcforge\\.[1-9][0-9]*$"))' "$component/release.json")
tag=$(jq -er '.upstreamTag | select(test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))' "$component/release.json")
upstream=$(jq -er '.upstreamCommit | select(test("^[a-f0-9]{40}$"))' "$component/release.json")
[[ "$version" == "${tag#v}"-arcforge.* ]]
track=${2:-linux-native}
case "$track" in
  linux-native) ;;
  *) echo "Usage: $0 OUTPUT [linux-native]" >&2; exit 2 ;;
esac
out=$(mkdir -p -- "$1" && cd -- "$1" && pwd)
work=$(realpath "$(mktemp -d)")
trap 'rm -rf -- "$work"' EXIT
source="$work/openclaw"

git init -q "$source"
git -C "$source" -c protocol.version=2 fetch --depth=1 --no-tags https://github.com/openclaw/openclaw.git "refs/tags/$tag"
[[ "$(git -C "$source" rev-parse 'FETCH_HEAD^{commit}')" == "$upstream" ]]
git -C "$source" -c advice.detachedHead=false checkout --quiet --detach "$upstream"
git -C "$source" apply --check "$component/webkit.patch"
git -C "$source" apply "$component/webkit.patch"
git -C "$source" apply "$component/webkit-input-admission.patch"
git -C "$source" apply "$component/desktop-cli-version.patch"
git -C "$source" apply "$component/desktop-link-registration.patch"
git -C "$source" apply "$component/gateway-switch-fixture.patch"
git -C "$source" apply "$component/resize-background.patch"

# Retarget the upstream DEB's manual update action and suppress its automatic
# update check. Arc Forge publishes a versioned DEB with no AppImage update feed.
python3 - "$source/apps/linux/src-tauri/src/updater.rs" <<'PY'
import sys
from pathlib import Path

file = Path(sys.argv[1])
source = file.read_text()
replacements = {
    'https://github.com/openclaw/openclaw/releases/latest':
        'https://github.com/arcforgelabs/openclaw/releases',
    'async fn run_check(app: AppHandle, manual: bool) {':
        '''async fn run_check(app: AppHandle, manual: bool) {
    if arcforge_manual_updates(&app, manual) {
        return;
    }''',
    '#[tauri::command]\npub fn open_release_page':
        '''fn arcforge_manual_updates(app: &AppHandle, manual: bool) -> bool {
    if option_env!("ARCFORGE_DESKTOP_DEB").is_none() {
        return false;
    }
    if manual {
        if let Err(error) = open_release_page(app.clone()) {
            crate::notify::notify(app, "OpenClaw", &error);
        }
    }
    true
}

#[tauri::command]
pub fn open_release_page''',
}
for before, after in replacements.items():
    if source.count(before) != 1:
        raise SystemExit(f"Review the manual update port at {before!r}")
    source = source.replace(before, after, 1)
file.write_text(source)
PY

cd -- "$source"
corepack enable
export npm_config_cache="$work/npm-cache"
pnpm install --frozen-lockfile --prefer-offline \
  --store-dir "$work/pnpm-store" \
  --config.ignore-scripts=false --config.engine-strict=false \
  --config.enable-pre-post-scripts=true --config.side-effects-cache=true

# Stage the bundled runtime first. The JS build and package-manager stores
# would otherwise fill the hosted runner's disk during compilation and bundling.
df -h "$work"
TAURI_ENV_TARGET_TRIPLE=x86_64-unknown-linux-gnu node apps/linux/scripts/stage-runtime.mjs
runtime=apps/linux/src-tauri/target/desktop-runtime
jq -e '.platform == "linux" and .arch == "x64" and .runtime.entry == "package/node_modules/openclaw/openclaw.mjs"' "$runtime/manifest.json" >/dev/null
test -s "$runtime/package/node_modules/openclaw/openclaw.mjs"
test "$(realpath "$work")" = "$(dirname "$source")"
rm -rf -- "$work/npm-cache" "$work/pnpm-store" "$source/node_modules" "$source/dist"
df -h "$work"

# Reuse the upstream Tauri bundle and native browser fixtures.
cd apps/linux/src-tauri
export ARCFORGE_DESKTOP_DEB=1 ARCFORGE_DESKTOP_RUNTIME_VERSION="${tag#v}"
app_id=au.arcforge.openclaw.desktop
desktop_exec=openclaw-arcforge-desktop
config=$(jq -cn --arg version "$version" --arg appId "$app_id" '{
  version: $version,
  productName: "Arc Forge OpenClaw",
  mainBinaryName: "openclaw-arcforge-desktop",
  identifier: $appId,
  build: {beforeBuildCommand: null},
  bundle: {
    createUpdaterArtifacts: false,
    linux: {
      deb: {
        desktopTemplate: "target/arcforge/openclaw-hidden.desktop",
        depends: ["gstreamer1.0-libav", "gstreamer1.0-plugins-good", "gstreamer1.0-plugins-bad",
                  "at-spi2-core", "dbus", "libglib2.0-bin", "gnome-keyring", "python3", "python3-gi"],
        files: {
          "/usr/share/applications/openclaw-arcforge-desktop.desktop": "target/arcforge/openclaw.desktop",
          "/usr/share/doc/arc-forge-openclaw/LICENSE": "../../../LICENSE"
        }
      }
    }
  }
}')
install -Dm644 "$component/openclaw.desktop" target/arcforge/openclaw.desktop
cp target/arcforge/openclaw.desktop target/arcforge/openclaw-hidden.desktop
printf 'NoDisplay=true\n' >> target/arcforge/openclaw-hidden.desktop
pnpm --store-dir "$work/pnpm-store" dlx @tauri-apps/cli@2.11.4 build --bundles deb --config "$config"
shopt -s nullglob
packages=(target/release/bundle/deb/*.deb)
[[ "${#packages[@]}" -eq 1 ]]
package="$out/arc-forge-openclaw-${track}_${version}_amd64.deb"
install -m644 "${packages[0]}" "$package"
[[ "$(dpkg-deb -f "$package" Version)" == "$version" ]]
[[ "$(dpkg-deb -f "$package" Architecture)" == amd64 ]]
[[ "$(dpkg-deb -f "$package" Package)" != openclaw ]]

dpkg-deb -x "$package" "$work/package"
test -x "$work/package/usr/bin/openclaw-arcforge-desktop"
cmp ../../../LICENSE "$work/package/usr/share/doc/arc-forge-openclaw/LICENSE"
sudo apt-get install -y --reinstall -- "$package"
cmp "$work/package/usr/bin/openclaw-arcforge-desktop" /usr/bin/openclaw-arcforge-desktop
cmp target/arcforge/openclaw.desktop "$work/package/usr/share/applications/openclaw-arcforge-desktop.desktop"
grep -Fx "Exec=$desktop_exec" "$work/package/usr/share/applications/openclaw-arcforge-desktop.desktop"
grep -Fx 'Name=Arc Forge OpenClaw Desktop' "$work/package/usr/share/applications/openclaw-arcforge-desktop.desktop"
grep -Fx 'NoDisplay=true' "$work/package/usr/share/applications/Arc Forge OpenClaw.desktop"
test -s "$work/package/usr/share/icons/hicolor/32x32/apps/openclaw-arcforge-desktop.png"

mkdir -p "$out/proof"
xvfb-run -a -s '-screen 0 1280x1024x24' dbus-run-session -- \
  /usr/bin/python3 ../tests/first_run.py /usr/bin/openclaw-arcforge-desktop --inline-browser \
  --artifacts-dir "$out/proof" 2>&1 | tee "$out/proof/native-browser.log"
OPENCLAW_TEST_APP_ID="$app_id" xvfb-run -a -s '-screen 0 1440x1080x24' dbus-run-session -- \
  /usr/bin/python3 ../tests/first_run.py /usr/bin/openclaw-arcforge-desktop --gateway-switch \
  --artifacts-dir "$out/proof" 2>&1 | tee "$out/proof/gateway-switch.log"

cd -- "$out"
sha256sum -- "${package##*/}" > SHA256SUMS
jq -n --arg version "$version" --arg tag "$tag" --arg upstream "$upstream" --arg track "$track" \
  --arg platform "$platform_commit" \
  --arg package "${package##*/}" --arg sha256 "$(cut -d ' ' -f1 SHA256SUMS)" \
  '{version:$version, track:$track, upstreamTag:$tag, upstreamCommit:$upstream, platformCommit:$platform,
    package:$package, sha256:$sha256}' > build.json
