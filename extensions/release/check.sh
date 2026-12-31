#!/usr/bin/env bash
# Run after npm test and build, from the repository root.
set -euo pipefail
plugin=$1
destination=$2
shift 2
if [[ $plugin == xero ]]; then
  python3 -m venv "$RUNNER_TEMP/connector-venv"
  py="$RUNNER_TEMP/connector-venv/bin/python"
  "$py" -m pip install --quiet cryptography==46.0.3
  for test in extensions/xero/connector/tests/test_*.py; do "$py" -B "$test"; done
fi
python3 -BI extensions/release/pack.py "$plugin" "$destination" "$@"
mkdir "$destination-unpacked"
tar -xzf "$destination"/*.tgz --strip-components=1 -C "$destination-unpacked"
extensions/release/node_modules/.bin/clawhub package validate "$destination-unpacked" --out "$destination-report"
