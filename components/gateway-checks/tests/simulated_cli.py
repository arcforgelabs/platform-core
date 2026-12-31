"""Run plugin tasks with a simulated CLI and record their arguments."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import yaml

ROLE = Path(__file__).resolve().parents[2] / 'gateway-setup/ansible/roles/openclaw-gateway'

def run(tasks, findings, check=False, extra=None, audit_rc=0):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        calls = root / "calls.jsonl"
        cli = root / "cli.py"
        cli.write_text(
            "import json,sys\n"
            f"with open({str(calls)!r}, 'a') as f: f.write(json.dumps(sys.argv[1:]) + '\\n')\n"
            "if sys.argv[1:] == ['--version']: print('OpenClaw 2026.11.2 (abc1234)')\n"
            f"elif sys.argv[1:3] == ['security', 'audit']:\n"
            f"    print(json.dumps({{'findings': {findings!r}}}) if {audit_rc} == 0 else 'no config yet')\n"
            f"    sys.exit({audit_rc})\n"
            "elif sys.argv[1:3] == ['plugins', 'list']: print(json.dumps({'plugins': [{'id': 'lossless-claw', 'version': '1.2.0'}]}))\n"
            "elif sys.argv[1:3] == ['plugins', 'inspect']: print(json.dumps({'install': {'source': 'npm', 'resolvedName': '@martian-engineering/lossless-claw', 'version': '1.2.0'}}))\n"
        )
        play = root / "play.yml"
        play.write_text(yaml.safe_dump([{
            "hosts": "localhost", "connection": "local", "gather_facts": False,
            "vars": {
                "openclaw_gateway_cli": [shutil.which("python3"), str(cli)],
                "openclaw_gateway_user": os.environ["USER"], "openclaw_gateway_env": {},
                "ansible_become": False, "openclaw_gateway_audit_max_warnings": 3, **(extra or {}),
            },
            "tasks": tasks,
        }]))
        result = subprocess.run(
            [shutil.which("ansible-playbook"), "-i", "localhost,", *(["-C"] if check else []), str(play)],
            text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60,
            env=dict(os.environ, ANSIBLE_ROLES_PATH=str(ROLE.parent)),
        )
        lines = calls.read_text().splitlines() if calls.exists() else []
        return result, [json.loads(line) for line in lines]
