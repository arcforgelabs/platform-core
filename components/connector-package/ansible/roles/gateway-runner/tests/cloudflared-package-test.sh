#!/usr/bin/env bash
# Hosted role-test only: actual package/maintainer scripts in a throwaway Ubuntu
# container with read-only /repo. Never run on the gateway or an ordinary host.
set -euo pipefail
[[ -f /.dockerenv && $(id -u) == 0 && -f /repo/versions.yaml ]] || {
  echo "Run only in the role-test throwaway container with /repo mounted read-only" >&2
  exit 2
}
if ! awk '$5 == "/repo" && $6 ~ /(^|,)ro(,|$)/ { found=1 } END { exit !found }' /proc/self/mountinfo; then
  echo "/repo must be a read-only source mount" >&2
  exit 2
fi
export DEBIAN_FRONTEND=noninteractive
# Refresh authenticated Ubuntu indexes without reusing a stale mirror response.
apt-get -o Acquire::http::No-Cache=true -o Acquire::By-Hash=force update -qq
apt-get install -y -qq --no-install-recommends python3 python3-apt python3-venv python3-yaml python3-jinja2 python3-cryptography python3-packaging python3-resolvelib ca-certificates
python3 /repo/scripts/install-ansible /tmp/package-venv
# No host environment, credentials, socket, config or Ansible plugin path.
exec env -i PATH=/tmp/package-venv/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  HOME=/tmp/package-home LANG=C.UTF-8 LC_ALL=C.UTF-8 \
  /tmp/package-venv/bin/python3 -I /repo/ansible/roles/gateway-runner/tests/cloudflared-package-test.py
