#!/usr/bin/env bash
set -euo pipefail

role="$(cd "$(dirname "$0")/.." && pwd)"
version="$(awk '$1 == "openclaw_gateway_version:" {print $2}' "$role/defaults/main.yml")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

npm install --prefix "$work/oc" --no-audit --no-fund --ignore-scripts --silent "openclaw@$version"
openclaw=("node" "$work/oc/node_modules/openclaw/openclaw.mjs")
echo "OpenClaw: $("${openclaw[@]}" --version 2>/dev/null | tail -n 1)"

base="$work/base"
mkdir -p "$base/.openclaw"
printf '{}\n' > "$base/.openclaw/openclaw.json"
read -r lossless_version local_browser_version < <(python3 - "$role" "$version" <<'PYTHON'
import json, sys
from pathlib import Path
role = Path(sys.argv[1])
sys.path.insert(0, str(role / 'filter_plugins'))
from managed_plugins import targets
selected = targets(json.loads((role / 'files/managed-plugins.json').read_text()), sys.argv[2])
print(selected['lossless-claw'], selected['arcforgelabs-robo-local-browser'])
PYTHON
)
HOME="$base" OPENCLAW_STATE_DIR="$base/.openclaw" OPENCLAW_CONFIG_PATH="$base/.openclaw/openclaw.json" \
  "${openclaw[@]}" plugins install "clawhub:@martian-engineering/lossless-claw@$lossless_version" \
  --no-enable --accept-capabilities >/dev/null
HOME="$base" OPENCLAW_STATE_DIR="$base/.openclaw" OPENCLAW_CONFIG_PATH="$base/.openclaw/openclaw.json" \
  "${openclaw[@]}" plugins install "npm:@openclaw/diagnostics-otel@$version" \
  --force --pin --no-enable --accept-capabilities >/dev/null
HOME="$base" OPENCLAW_STATE_DIR="$base/.openclaw" OPENCLAW_CONFIG_PATH="$base/.openclaw/openclaw.json" \
  "${openclaw[@]}" plugins install "npm:@openclaw/parallel-plugin@$version" \
  --force --pin --no-enable --accept-capabilities >/dev/null
HOME="$base" OPENCLAW_STATE_DIR="$base/.openclaw" OPENCLAW_CONFIG_PATH="$base/.openclaw/openclaw.json" \
  "${openclaw[@]}" plugins install "clawhub:@arcforgelabs/openclaw-robo-local-browser@$local_browser_version" \
  --no-enable --accept-capabilities >/dev/null

with_plugins() {
  local state="$1/.openclaw"
  mv "$state/openclaw.json" "$state/recommended-setup.json"
  cp -a "$base/.openclaw/." "$state/"
  python3 - "$state" <<'PYTHON'
import json, sys
from pathlib import Path
root = Path(sys.argv[1]); config = root / 'openclaw.json'
installed = json.loads(config.read_text()); setup = json.loads((root / 'recommended-setup.json').read_text())
plugins = installed.get('plugins', {})
plugins['entries'] = dict(plugins.get('entries', {}), **setup['plugins']['entries'])
plugins['slots'] = setup['plugins']['slots']
installed.update(setup); installed['plugins'] = plugins
config.write_text(json.dumps(installed))
PYTHON
}

check_memory() {
  HOME="$1" OPENCLAW_STATE_DIR="$1/.openclaw" OPENCLAW_CONFIG_PATH="$1/.openclaw/openclaw.json" \
    "${openclaw[@]}" plugins list --json >"$work/plugins" 2>>"$work/out" &&
    python3 - "$work/plugins" "$lossless_version" "$1/.openclaw/openclaw.json" "$local_browser_version" <<'PYTHON'
import json, sys
plugins = {p['id']: p for p in json.load(open(sys.argv[1]))['plugins']}
config = json.load(open(sys.argv[3]))
assert plugins['lossless-claw']['version'] == sys.argv[2], plugins.get('lossless-claw')
for name in ['lossless-claw', 'knowledge']:
    assert plugins[name]['enabled'], plugins[name]
assert not plugins.get('memory-core', {}).get('enabled', False), plugins.get('memory-core')
assert config['plugins']['slots'] == {'contextEngine': 'lossless-claw', 'memory': 'knowledge'}, config['plugins']['slots']
assert config['memory']['search'] == {'sources': ['memory'], 'rememberAcrossConversations': False}, config['memory']
assert plugins['diagnostics-otel']['enabled'], plugins.get('diagnostics-otel')
assert plugins['parallel']['enabled'], plugins.get('parallel')
desktop_browser = plugins['arcforgelabs-robo-local-browser']
assert desktop_browser['version'] == sys.argv[4] and desktop_browser['enabled'], desktop_browser
assert 'local_browser' in config['tools']['alsoAllow']
assert 'local_browser' in config['tools']['sandbox']['tools']['alsoAllow']
assert config['tools']['web']['search']['provider'] == 'parallel-free'
browser = config['agents']['defaults']['sandbox']['browser']
assert browser['enabled'] and not browser['allowHostControl'] and browser['binds'] == [], browser
otel = config['diagnostics']['otel']
assert (otel['metrics'], otel['traces'], otel['logs'], otel['captureContent']) == (True, False, False, False), otel
assert otel['metricsEndpoint'] == 'http://127.0.0.1:4318/v1/metrics', otel
PYTHON
}

fail=0
for openai in false true; do
  home="$work/home-$openai"
  mkdir -p "$home/.openclaw"
  ANSIBLE_LOCALHOST_WARNING=false ansible localhost -c local -i localhost, \
    -m ansible.builtin.copy \
    -a "dest=$home/.openclaw/openclaw.json content={{ lookup('ansible.builtin.template', '$role/templates/recommended-setup.json.j2') }}" \
    -e "@$role/tests/recommended-setup-vars.yml" -e "openclaw_gateway_has_openai_key=$openai" \
    -e openclaw_gateway_box_stats=true -e openclaw_gateway_local_browser_ready=true \
    -e ansible_python_interpreter=auto_silent >/dev/null
  with_plugins "$home"
  if HOME="$home" OPENCLAW_STATE_DIR="$home/.openclaw" OPENCLAW_CONFIG_PATH="$home/.openclaw/openclaw.json" "${openclaw[@]}" config validate >"$work/out" 2>&1; then
    echo "PASS openai_key=$openai"
  else
    echo "FAIL openai_key=$openai"
    grep -v -i 'experimentalwarning\|trace-warnings' "$work/out" || true
    fail=1
    continue
  fi
  if check_memory "$home"; then
    echo "PASS memory plugins openai_key=$openai"
  else
    echo "FAIL memory plugins openai_key=$openai"
    grep -v -i 'experimentalwarning\|trace-warnings' "$work/out" || true
    fail=1
  fi
  if HOME="$home" OPENCLAW_STATE_DIR="$home/.openclaw" OPENCLAW_CONFIG_PATH="$home/.openclaw/openclaw.json" "${openclaw[@]}" sandbox explain --json >"$work/explain" 2>"$work/out" &&
    node -e '
      const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).sandbox;
      const need = ["browser", "memory_search", "web_search", "automations", "skill_workshop"];
      const miss = need.filter((t) => !p.tools.allow.includes(t) || p.tools.deny.includes(t));
      const gateway = p.tools.allow.includes("gateway");
      if (!p.sessionIsSandboxed || p.workspaceAccess !== "rw" || miss.length || gateway) {
        console.error("sandboxed=" + p.sessionIsSandboxed + " workspaceAccess=" + p.workspaceAccess + " missing=" + miss.join(",") + " gateway=" + gateway);
        process.exit(1);
      }' "$work/explain" 2>>"$work/out"; then
    echo "PASS sandbox openai_key=$openai"
  else
    echo "FAIL sandbox openai_key=$openai"
    grep -v -i 'experimentalwarning\|trace-warnings' "$work/out" || true
    fail=1
  fi
done

home="$work/home-clawrouter"
mkdir -p "$home/.openclaw"
ANSIBLE_LOCALHOST_WARNING=false ansible localhost -c local -i localhost, \
  -m ansible.builtin.copy \
  -a "dest=$home/.openclaw/openclaw.json content={{ lookup('ansible.builtin.template', '$role/templates/recommended-setup.json.j2') }}" \
  -e "@$role/tests/recommended-setup-vars.yml" -e openclaw_gateway_has_clawrouter_key=true -e openclaw_gateway_clawrouter_audio=true -e openclaw_gateway_clawrouter_model=openai/gpt-6-luna \
  -e openclaw_gateway_clawrouter_url=https://clawrouter.example.com -e ansible_python_interpreter=auto_silent >/dev/null
with_plugins "$home"
if HOME="$home" OPENCLAW_STATE_DIR="$home/.openclaw" OPENCLAW_CONFIG_PATH="$home/.openclaw/openclaw.json" "${openclaw[@]}" config validate >"$work/out" 2>&1 &&
  node -e '
    const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const p = c.models.providers.clawrouter, m = c.tools.media;
    if (p.baseUrl !== "https://clawrouter.example.com" || p.apiKey.id !== "/clawrouter/apiKey" ||
        c.agents.defaults.model.primary !== "clawrouter/openai/gpt-6-luna" ||
        c.plugins.slots.memory !== "knowledge" || c.memory.search.remote !== undefined ||
        m.models[0].provider !== "clawrouter" || m.models[0].model !== "gpt-4o-transcribe" || !m.audio.enabled) process.exit(1);' \
    "$home/.openclaw/openclaw.json" 2>>"$work/out"; then
  echo "PASS clawrouter box"
else
  echo "FAIL clawrouter box"
  grep -v -i 'experimentalwarning\|trace-warnings' "$work/out" || true
  fail=1
fi

home="$work/home-voice"
mkdir -p "$home/.openclaw"
ANSIBLE_LOCALHOST_WARNING=false ansible localhost -c local -i localhost, \
  -m ansible.builtin.copy \
  -a "dest=$home/.openclaw/openclaw.json content={{ lookup('ansible.builtin.template', '$role/templates/recommended-setup.json.j2') }}" \
  -e "@$role/tests/recommended-setup-vars.yml" \
  -e '{"openclaw_gateway_customer": {"id": "demo01", "phone": {"number": "+12025550123"}}, "openclaw_gateway_twilio_account_sid": "AC11111111111111111111111111111111"}' \
  -e ansible_python_interpreter=auto_silent >/dev/null
with_plugins "$home"
if HOME="$home" OPENCLAW_STATE_DIR="$home/.openclaw" OPENCLAW_CONFIG_PATH="$home/.openclaw/openclaw.json" "${openclaw[@]}" config validate >"$work/out" 2>&1 &&
  node -e '
    const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).plugins.entries["voice-call"];
    const c = v.config;
    if (!v.enabled || c.provider !== "twilio" || c.twilio.authToken.id !== "/voiceCall/twilioAuthToken" ||
        c.publicUrl !== "https://demo01-voice.example.com/voice/webhook" || c.serve.bind !== "127.0.0.1" ||
        c.serve.port !== 3334 || c.fromNumber !== "+12025550123" || c.skipSignatureVerification) process.exit(1);' \
    "$home/.openclaw/openclaw.json" 2>>"$work/out"; then
  echo "PASS voice box"
else
  echo "FAIL voice box"
  grep -v -i 'experimentalwarning\|trace-warnings' "$work/out" || true
  fail=1
fi

home="$work/home-arcforge"
mkdir -p "$home/.openclaw"
ANSIBLE_LOCALHOST_WARNING=false ansible localhost -c local -i localhost, \
  -m ansible.builtin.copy \
  -a "dest=$home/.openclaw/openclaw.json content={{ lookup('ansible.builtin.template', '$role/templates/recommended-setup.json.j2') }}" \
  -e "@$role/tests/recommended-setup-vars.yml" \
  -e '{"openclaw_gateway_identity": {"id": "demo02", "login": "arcforge", "agent_name": "Test", "support_email": "support@example.com"}, "openclaw_gateway_box_users": {"users": ["ann@example.com"], "administrators": ["bob@example.com"]}}' \
  -e ansible_python_interpreter=auto_silent >/dev/null
with_plugins "$home"
if HOME="$home" OPENCLAW_STATE_DIR="$home/.openclaw" OPENCLAW_CONFIG_PATH="$home/.openclaw/openclaw.json" "${openclaw[@]}" config validate >"$work/out" 2>&1; then
  echo "PASS arcforge box"
else
  echo "FAIL arcforge box"
  grep -v -i 'experimentalwarning\|trace-warnings' "$work/out" || true
  fail=1
fi

home="$work/home-meetings"
mkdir -p "$home/.openclaw"
ANSIBLE_LOCALHOST_WARNING=false ansible localhost -c local -i localhost, \
  -m ansible.builtin.copy \
  -a "dest=$home/.openclaw/openclaw.json content={{ lookup('ansible.builtin.template', '$role/templates/recommended-setup.json.j2') }}" \
  -e "@$role/defaults/main.yml" -e "@$role/tests/recommended-setup-vars.yml" \
  -e '{"openclaw_gateway_customer": {"id": "demo01", "meeting_capture": true}}' \
  -e ansible_python_interpreter=auto_silent >/dev/null
with_plugins "$home"
meeting_ok=1
for plugin in zoom-meetings teams-meetings google-meet; do
  HOME="$home" OPENCLAW_STATE_DIR="$home/.openclaw" OPENCLAW_CONFIG_PATH="$home/.openclaw/openclaw.json" \
    "${openclaw[@]}" plugins install "npm:@openclaw/$plugin@$version" --force --pin --no-enable --accept-capabilities >>"$work/out" 2>&1 || meeting_ok=0
done
if [ "$meeting_ok" = 1 ] &&
  HOME="$home" OPENCLAW_STATE_DIR="$home/.openclaw" OPENCLAW_CONFIG_PATH="$home/.openclaw/openclaw.json" "${openclaw[@]}" config validate >"$work/out" 2>&1 &&
  HOME="$home" OPENCLAW_STATE_DIR="$home/.openclaw" OPENCLAW_CONFIG_PATH="$home/.openclaw/openclaw.json" "${openclaw[@]}" plugins list --json >"$work/plugins" 2>>"$work/out" &&
  node -e '
    const fs = require("fs");
    const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const listed = Object.fromEntries(JSON.parse(fs.readFileSync(process.argv[2], "utf8")).plugins.map((p) => [p.id, p]));
    const ids = ["zoom-meetings", "teams-meetings", "google-meet"];
    const bad = ids.filter((id) => !listed[id] || !listed[id].enabled || c.plugins.entries[id].config.defaultMode !== "transcribe");
    if (bad.length || c.browser.executablePath !== "/usr/bin/google-chrome-stable" || c.browser.headless !== false ||
        c.desktop.host.port !== 5900 || c.env.vars.DISPLAY !== ":1" ||
        c.tools.media !== undefined || c.transcripts !== undefined) { console.error("bad=" + bad.join(",")); process.exit(1); }' \
    "$home/.openclaw/openclaw.json" "$work/plugins" 2>>"$work/out"; then
  echo "PASS meeting capture box"
else
  echo "FAIL meeting capture box"
  grep -v -i 'experimentalwarning\|trace-warnings' "$work/out" || true
  fail=1
fi

exit "$fail"
