#!/usr/bin/env bash
# Real-flow proof of the Bitwarden autofill plugin, off production.
#
# A throwaway Vaultwarden (a Bitwarden-compatible server) holds a test account
# made by script. OpenClaw and the Bitwarden CLI are the role's pins
# (versions.yml). The plugin is built,
# packed and installed with the role's steps (tasks/bitwarden.yml), its 3 keys
# go into the gateway secret store, and one chat turn per decision runs with a
# stand-in model. run.mjs answers the Approve card (Allow once, then Deny) and
# checks the page, the tool results and every file for the test values.
#
# Needs: docker, openssl, node 24, and Chrome or Chromium (CHROME=<path>).
#   extensions/bitwarden/e2e/run.sh
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
plugin=$(cd "$here/.." && pwd)
defaults="$here/versions.yml"
pin() { sed -n "s/^$1: *\"\{0,1\}\([^\"]*\)\"\{0,1\} *$/\1/p" "$defaults"; }
OC_VERSION=$(pin openclaw_gateway_version)
BW_VERSION=$(pin openclaw_gateway_bitwarden_cli_version)
VAULTWARDEN=vaultwarden/server:1.37.5@sha256:4fe17f415f90087377d37c755e0ea3cf189dcc6794e49cdd2a9adbb4937d9e1f
[ -n "$OC_VERSION" ] && [ -n "$BW_VERSION" ] || { echo "role pins not found in $defaults" >&2; exit 1; }

work=$(mktemp -d)
vw=bw-e2e-$$
cleanup() {
  docker rm -f "$vw" >/dev/null 2>&1 || true
  # Each background process leads its own group (spawned detached): stop the group.
  if [ -f "$work/pids" ]; then
    while read -r pid; do kill -- "-$pid" 2>/dev/null || true; done <"$work/pids"
    sleep 2
  fi
  rm -rf "$work" 2>/dev/null || true
}
trap cleanup EXIT
step() { echo "::group::$1" 2>/dev/null; echo "== $1"; }
done_() { echo "::endgroup::"; }

step "Pinned OpenClaw $OC_VERSION and Bitwarden CLI $BW_VERSION"
npm install --global --prefix "$work/oc" --no-audit --no-fund --loglevel=error "openclaw@$OC_VERSION" >/dev/null & a=$!
npm install --global --prefix "$work/bw" --no-audit --no-fund --loglevel=error "@bitwarden/cli@$BW_VERSION" >/dev/null & b=$!
docker pull -q "$VAULTWARDEN" >/dev/null & c=$!
wait "$a" && wait "$b" && wait "$c"
done_

step "Throwaway Vaultwarden with a self-signed certificate"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$work/key.pem" -out "$work/cert.pem" -days 1 \
  -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,DNS:login.test,IP:127.0.0.1" 2>/dev/null
chmod 644 "$work/key.pem"
docker run -d --name "$vw" -e SIGNUPS_ALLOWED=true -e I_REALLY_WANT_VOLATILE_STORAGE=true \
  -e DOMAIN=https://127.0.0.1:8222 -e 'ROCKET_TLS={certs="/ssl/cert.pem",key="/ssl/key.pem"}' \
  -v "$work:/ssl:ro" -p 127.0.0.1:8222:80 "$VAULTWARDEN" >/dev/null
done_

step "Build, pack and install the plugin as the role does"
# The role's source list (openclaw_gateway_bitwarden_files), so a file missing there fails here too.
files=$(sed -n 's/^openclaw_gateway_bitwarden_files: *\[\(.*\)\] *$/\1/p' "$defaults" | tr -d ' ' | tr ',' ' ')
[ -n "$files" ] || { echo "openclaw_gateway_bitwarden_files not found in $defaults" >&2; exit 1; }
mkdir -p "$work/build"
# shellcheck disable=SC2086  # a word list on purpose
(cd "$plugin" && cp -r $files "$work/build/")
(cd "$work/build" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null && npm run build >/dev/null \
  && mkdir pkg && cp -r package.json openclaw.plugin.json README.md LICENSE lib skills pkg/ \
  && cd pkg && npm pack --silent >"$work/packed")
version=$(node -p 'require(process.argv[1]).version' "$plugin/package.json")
[ "$(tail -1 "$work/packed")" = "arcforgelabs-openclaw-bitwarden-autofill-$version.tgz" ] || { echo "packed $(tail -1 "$work/packed"), reviewed $version" >&2; exit 1; }
archive="$work/build/pkg/$(tail -1 "$work/packed")"
# Gateway state, home and temporary files (its file log too) stay in $work, which the scan reads.
export OPENCLAW_STATE_DIR="$work/state" HOME="$work/home" TMPDIR="$work/tmp"
mkdir -p "$HOME" "$TMPDIR"
"$work/oc/bin/openclaw" plugins install "$archive" --force --accept-capabilities \
  --acknowledge-install-policy-warning --no-enable >/dev/null
done_

# Test fixture only: bw trusts the throwaway server's certificate. The plugin
# runs bw with PATH, HOME and LANG only, so the trust goes in a wrapper.
cat >"$work/bw-wrapper.sh" <<EOF
#!/bin/sh
export NODE_EXTRA_CA_CERTS="$work/cert.pem"
echo "\$1" >>"$work/bw-calls"
exec "$work/bw/bin/bw" "\$@"
EOF
chmod +x "$work/bw-wrapper.sh"

step "Proof"
WORK="$work" OC_DIR="$work/oc/lib/node_modules/openclaw" OC_BIN="$work/oc/bin/openclaw" \
  BW_BIN="$work/bw-wrapper.sh" VW_URL=https://127.0.0.1:8222 CHROME="${CHROME:-}" \
  NODE_EXTRA_CA_CERTS="$work/cert.pem" NO_PROXY=127.0.0.1,localhost,login.test node "$here/run.mjs"
done_
