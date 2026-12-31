#!/usr/bin/env bash
# This helper is for disposable loopback servers only.
set -euo pipefail
umask 077
unset BAO_TOKEN BAO_ADDR BAO_CACERT BAO_SKIP_VERIFY BAO_NAMESPACE
UNSEAL_HOST=localhost
UNSEAL_KEY_NAME=fixture-transit
say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

need_tools() {
  local t
  for t in "$@"; do command -v "$t" >/dev/null || die "missing tool: $t"; done
}

bao_state() {
  local out rc=0
  out="$(bao status -format=json 2>/dev/null)" || rc=$?
  if [ "$rc" = 1 ] || ! printf '%s' "$out" | jq -e 'has("initialized")' >/dev/null 2>&1; then
    die "cannot reach OpenBao at $BAO_ADDR; nothing done"
  fi
  if [ "$(printf '%s' "$out" | jq -r .initialized)" = false ]; then
    echo uninitialised
  elif [ "$(printf '%s' "$out" | jq -r .sealed)" = true ]; then
    echo sealed
  else
    echo unsealed
  fi
}

wait_unsealed() {
  local _
  for _ in $(seq 30); do
    [ "$(bao_state)" = unsealed ] && return 0
    sleep 2
  done
  return 1
}

wait_active() {
  local _ code
  for _ in $(seq 60); do
    code="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 5 \
      ${BAO_CACERT:+--cacert "$BAO_CACERT"} "$BAO_ADDR/v1/sys/health" || true)"
    [ "$code" = 200 ] && return 0
    sleep 0.5
  done
  return 1
}

unseal_snapshot_check() {
  local journal line
  unseal_ssh systemctl start openbao-snapshot.service || true
  journal="$(unseal_ssh journalctl -u openbao-snapshot.service -n 20 --no-pager -o cat)"
  if ! grep -q '^login ok' <<<"$journal" || ! grep -q '^uploaded ' <<<"$journal"; then
    say "snapshot job journal on $UNSEAL_HOST:" >&2
    while IFS= read -r line; do say "  $line"; done <<<"$journal" >&2
    grep -q '^login ok' <<<"$journal" || die "snapshot job could not sign in"
    die "snapshot job signed in but did not upload"
  fi
  say "snapshot sign-in and upload: ok"
}

unseal_from_stdin() {
  local cacert=() migrate=false
  [ "${1:-}" = migrate ] && migrate=true
  [ -n "${BAO_CACERT:-}" ] && cacert=(--cacert "$BAO_CACERT")
  jq -Rc --argjson m "$migrate" '{key: ., migrate: $m}' | curl -sS --fail "${cacert[@]}" -X PUT --data-binary @- \
    "$BAO_ADDR/v1/sys/unseal" | jq -r .sealed
}

unseal_configure() {
  wait_active || die "OpenBao at $BAO_ADDR did not become active after the unseal"
  bao secrets enable -path=transit transit >/dev/null
  bao write -f "transit/keys/$UNSEAL_KEY_NAME" type=aes256-gcm96 >/dev/null
  bao read -format=json "transit/keys/$UNSEAL_KEY_NAME" |
    jq -e '.data.exportable == false and .data.deletion_allowed == false' >/dev/null ||
    die "transit key $UNSEAL_KEY_NAME is exportable or deletable"
  bao policy write "$UNSEAL_KEY_NAME" "$(dirname "${BASH_SOURCE[0]}")/transit.hcl" >/dev/null
  bao token create -orphan -no-default-policy -policy="$UNSEAL_KEY_NAME" \
    -period=24h -display-name="$UNSEAL_KEY_NAME" -field=token
}

bao_any_addr() {
  local addrs=() a code standby="" first
  if [ -n "${OPENBAO_ADDRS:-}" ]; then
    read -r -a addrs <<<"$OPENBAO_ADDRS"
  else
    die "Set OPENBAO_ADDRS to synthetic voters"
  fi
  for a in "${addrs[@]}"; do
    code="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 5 \
      ${BAO_CACERT:+--cacert "$BAO_CACERT"} "$a/v1/sys/health" || true)"
    if [ "$code" = 200 ]; then printf '%s' "$a"; return 0; fi
    if [ "$code" = 429 ] && [ -z "$standby" ]; then standby="$a"; fi
  done
  [ -n "$standby" ] || die "no OpenBao voter answers as unsealed (tried: ${addrs[*]}); nothing done"
  printf '%s' "$standby"
}
