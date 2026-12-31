#!/usr/bin/env bash

. "$(dirname "$0")/lib.sh"

need_tools bao openssl jq curl

work="$(mktemp -d)"
export HOME="$work" NO_PROXY=127.0.0.1
upid="" mpid="" opid=""
stop() { [ -n "$1" ] && kill -INT "$1" 2>/dev/null && wait "$1" 2>/dev/null; return 0; }
cleanup() { stop "$opid"; stop "$mpid"; stop "$upid"; rm -rf "$work"; }
trap cleanup EXIT
pass=0
ok() { pass=$((pass + 1)); say "ok: $*"; }

uport=$((20000 + RANDOM % 10000)) mport=$((30000 + RANDOM % 10000))
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
  -subj /CN=localhost -addext "subjectAltName=IP:127.0.0.1" \
  -keyout "$work/tls.key" -out "$work/tls.crt" 2>/dev/null
export BAO_CACERT="$work/tls.crt"

conf() { # name port [seal stanza]
  mkdir -p "$work/$1"
  cat >"$work/$1.hcl" <<HCL
api_addr     = "https://127.0.0.1:$2"
cluster_addr = "https://127.0.0.1:$(($2 + 1))"
storage "raft" {
  path    = "$work/$1"
  node_id = "$1"
}
listener "tcp" {
  address         = "127.0.0.1:$2"
  cluster_address = "127.0.0.1:$(($2 + 1))"
  tls_cert_file   = "$work/tls.crt"
  tls_key_file    = "$work/tls.key"
}
${3:-}
HCL
}
wait_up() {
  local _
  for _ in $(seq 40); do
    curl -s --cacert "$BAO_CACERT" "$BAO_ADDR/v1/sys/seal-status" >/dev/null && return 0
    sleep 0.25
  done
  die "server at $BAO_ADDR did not start"
}
sealed() { [ "$(bao_state)" = sealed ]; }

conf unseal "$uport"
start_unseal() { bao server -config="$work/unseal.hcl" >>"$work/unseal.log" 2>&1 & upid=$!; }
start_unseal
UADDR="https://127.0.0.1:$uport"
export BAO_ADDR="$UADDR"
wait_up
[ "$(bao_state)" = uninitialised ] || die "unseal box did not start uninitialised"
init="$(bao operator init -key-shares=1 -key-threshold=1 -format=json)"
share() { jq -r '.unseal_keys_b64[0]' <<<"$init"; }
root="$(jq -r .root_token <<<"$init")"
[ "$(share | unseal_from_stdin)" = false ] || die "the share did not unseal the unseal box"
ok "one Shamir share, from stdin, unseals the unseal box"
token="$(BAO_TOKEN="$root" unseal_configure)"
[ -n "$token" ] || die "unseal_configure printed no token"
ok "transit key $UNSEAL_KEY_NAME made, not exportable, not deletable"

t() { BAO_TOKEN="$token" bao "$@" >/dev/null 2>&1; }
ct="$(BAO_TOKEN="$token" bao write -field=ciphertext "transit/encrypt/$UNSEAL_KEY_NAME" plaintext=dGVzdA==)"
[ "$(BAO_TOKEN="$token" bao write -field=plaintext "transit/decrypt/$UNSEAL_KEY_NAME" ciphertext="$ct")" = dGVzdA== ] ||
  die "token cannot decrypt"
ok "token encrypts and decrypts with $UNSEAL_KEY_NAME"
for denied in "read transit/keys/$UNSEAL_KEY_NAME" "write -f transit/keys/other" \
  "write -f transit/keys/$UNSEAL_KEY_NAME/rotate" "read transit/export/encryption-key/$UNSEAL_KEY_NAME" \
  "read sys/mounts" "write -f auth/token/create" "read sys/storage/raft/snapshot"; do

  if t $denied; then die "token may: $denied"; fi
done
ok "token may not read, rotate, export or add keys, list mounts, make tokens or snapshot"
BAO_TOKEN="$token" bao token lookup -format=json |
  jq -e '.data.orphan == true and .data.period == 86400 and .data.policies == ["fixture-transit"]' >/dev/null ||
  die "token is not an orphan 24-hour periodic token with one policy"
t token renew || die "token cannot renew itself"
ok "token is orphan, periodic (24h), one policy, renews itself"

conf main "$mport" "seal \"transit\" {
  address     = \"$UADDR\"
  key_name    = \"$UNSEAL_KEY_NAME\"
  mount_path  = \"transit/\"
  tls_ca_cert = \"$BAO_CACERT\"
}"
start_main() { BAO_TOKEN="$token" bao server -config="$work/main.hcl" >>"$work/main.log" 2>&1 & mpid=$!; }
start_main
export BAO_ADDR="https://127.0.0.1:$mport"
wait_up
mroot="$(bao operator init -recovery-shares=1 -recovery-threshold=1 -format=json | jq -r .root_token)"
wait_unsealed || die "main did not unseal through transit"
BAO_TOKEN="$mroot" bao status -format=json | jq -e '.type == "transit"' >/dev/null || die "main seal type is not transit"
ok "main initialises and unseals through the unseal box"
stop "$mpid"; start_main; wait_up
wait_unsealed || die "main did not unseal by itself after a restart"
ok "main unseals by itself after a restart"

stop "$upid"; start_unseal
BAO_ADDR="$UADDR" wait_up
BAO_ADDR="$UADDR" sealed || die "unseal box came back unsealed without its share"

stop "$mpid"; start_main
for _ in $(seq 40); do kill -0 "$mpid" 2>/dev/null || break; sleep 0.25; done
if kill -0 "$mpid" 2>/dev/null; then die "main is still running while the unseal box is sealed"; fi
wait "$mpid" 2>/dev/null || true
mpid=""
grep -q 'Error configuring seal "transit"' "$work/main.log" || die "main stopped for another reason; see main.log"
ok "main does not start while the unseal box is sealed"
[ "$(share | BAO_ADDR="$UADDR" unseal_from_stdin)" = false ] || die "the share did not unseal the unseal box again"
start_main; wait_up
wait_unsealed || die "main did not unseal after the unseal box was unsealed"
ok "after the share unseals the unseal box, main unseals again"

moport=$((mport + 100))
head -c 32 /dev/urandom >"$work/k1.key"
static_stanza="seal \"static\" {
  current_key_id = \"k1\"
  current_key    = \"file://$work/k1.key\"
  DISABLED
}"
transit_stanza="seal \"transit\" {
  address     = \"$UADDR\"
  key_name    = \"$UNSEAL_KEY_NAME\"
  mount_path  = \"transit/\"
  tls_ca_cert = \"$BAO_CACERT\"
}"
conf moved "$moport" "${static_stanza/DISABLED/}"
start_moved() { BAO_TOKEN="$token" bao server -config="$work/moved.hcl" >>"$work/moved.log" 2>&1 & opid=$!; }
start_moved
export BAO_ADDR="https://127.0.0.1:$moport"
wait_up
recovery="$(bao operator init -recovery-shares=1 -recovery-threshold=1 -format=json | jq -r '.recovery_keys_b64[0]')"
wait_unsealed || die "moved did not unseal with the static seal"
stop "$opid"
conf moved "$moport" "${static_stanza/DISABLED/disabled = \"true\"}
$transit_stanza"
start_moved; wait_up
curl -sS --cacert "$BAO_CACERT" "$BAO_ADDR/v1/sys/seal-status" | jq -e '.sealed and .migration' >/dev/null ||
  die "moved is not sealed in migration mode"
[ "$(printf '%s\n' "$recovery" | unseal_from_stdin migrate)" = false ] || die "the recovery key did not finish the seal move"
wait_unsealed || die "moved did not unseal after the seal move"
[ "$(curl -sS --cacert "$BAO_CACERT" "$BAO_ADDR/v1/sys/seal-status" | jq -r .type)" = transit ] || die "moved seal type is not transit"
stop "$opid"
conf moved "$moport" "$transit_stanza"
start_moved; wait_up
wait_unsealed || die "moved did not unseal by itself on the transit seal alone"
stop "$opid"; opid=""
ok "static seal moves to transit with the recovery key, then unseals by itself"
unset recovery
unset init root token mroot

fake_journal="$work/journal"
unseal_ssh() {
  case "$*" in
    "systemctl start openbao-snapshot.service") return 0 ;;
    *"-o cat"*) cat "$fake_journal" ;;
    *) sed 's/^/Nov 04 08:48:59 box openbao-snapshot[1]: /' "$fake_journal" ;;
  esac
}
printf 'login ok\nuploaded example-snapshots/box/x.snap (100 bytes)\n' >"$fake_journal"
(unseal_snapshot_check >/dev/null) || die "a good snapshot run failed the check"
printf 'login ok\ncurl: (22) The requested URL returned error: 403\n' >"$fake_journal"
if out="$(unseal_snapshot_check 2>&1)"; then die "a failed upload passed the check"; fi
grep -q 'returned error: 403' <<<"$out" || die "the check did not print the job's error"
ok "snapshot check passes a good upload, and stops on a failed one with the job's error"
say "passed: $pass"
