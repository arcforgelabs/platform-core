#!/usr/bin/env python3
"""Prove shared selection and exercise the actual role with a synthetic CLI."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROLE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROLE / 'filter_plugins'))
from managed_plugins import managed_plan, targets, plugin_debt, LOSSLESS_SURFACE

CATALOG = json.loads((ROLE / 'files/managed-plugins.json').read_text())
LOSSLESS = 'lossless-claw'
BROWSER = 'arcforgelabs-robo-local-browser'
RUNTIME = 'OpenClaw 2026.12.17'
PACKAGE = CATALOG[LOSSLESS]['package']
LEGACY = dict(acceptedSurfaceHash=LOSSLESS_SURFACE, source='npm', version='1.2.0', resolvedName=PACKAGE)


def record(name, version):
    return dict(acceptedSurfaceHash=LOSSLESS_SURFACE, source='clawhub', clawhubUrl='https://clawhub.ai',
                clawhubPackage=CATALOG[name]['package'], version=version)


class PluginPolicy(unittest.TestCase):
    def test_owed_steps(self):
        self.assertEqual(plugin_debt({'update': {}}), [])
        self.assertEqual(plugin_debt({'update': {}, 'owedSteps': [{'id': 'shell-completion'},
                         {'id': 'plugin-convergence'}]}), ['plugin-convergence'])
        for status in [{}, {'update': {}, 'runStatusPending': 'busy'}, {'update': {}, 'activeRun': {'id': 'x'}}]:
            with self.assertRaises(ValueError):
                plugin_debt(status)

    def test_compatibility(self):
        sample = {'x': {'releases': {'1.9.0': '2026.11.1', '1.10.0': '2026.12.4'}}}
        self.assertEqual(targets(sample, '2026.12.4-beta.1'), {'x': '1.9.0'})
        self.assertEqual(targets(sample, '2026.12.4-1'), {'x': '1.10.0'})
        self.assertNotIn(BROWSER, targets(CATALOG, '2026.12.1'))
        self.assertIn(BROWSER, targets(CATALOG, '2026.12.4'))
        self.assertIn(LOSSLESS, targets(CATALOG, '2026.11.2'))

    def test_identity_and_no_downgrade(self):
        newer = record(LOSSLESS, '900.0.0')
        item = dict(id=LOSSLESS, version=newer['version'])
        plan = lambda rows, r: managed_plan(CATALOG, '2026.11.2', rows, {LOSSLESS: r}, True)
        self.assertEqual(plan([item, {'id': 'customer'}], newer), [])
        for bad in [{}, dict(newer, source='npm'), dict(newer, version='1.2.0'),
                    dict(newer, clawhubPackage='other'), dict(newer, clawhubUrl='https://example.org')]:
            with self.assertRaises(ValueError):
                plan([item], bad)
        with self.assertRaises(ValueError):
            plan([item, item], newer)

    def run_role(self, initial, upgrade=True, check=False, wrong=False):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            state = root / 'state.json'
            state.write_text(json.dumps(initial))
            cli = root / 'cli.py'
            cli.write_text(f"""
import json, sys
from pathlib import Path
state = Path({str(state)!r})
records = json.loads(state.read_text())
args = sys.argv[1:]
if args == ['--version']:
    print({RUNTIME!r})
elif args == ['plugins','list','--json']:
    print(json.dumps(dict(plugins=[dict(id=k, version=r['version']) for k,r in records.items()])))
elif args[:2] == ['plugins','inspect']:
    print(json.dumps(dict(install=records[args[2]])))
elif args[:2] == ['update','status']:
    print(json.dumps(dict(update={{}})))
elif args[:2] == ['plugins','install']:
    name, version = args[2].removeprefix('clawhub:').rsplit('@', 1)
    key = next(k for k,v in {CATALOG!r}.items() if v['package']==name)
    consent = key not in records or records[key]['source'] == 'npm'
    assert args[3:] == (['--force'] if key in records else []) + ['--no-enable'] + (['--accept-capabilities'] if consent else [])
    records[key] = dict(acceptedSurfaceHash={LOSSLESS_SURFACE!r}, source='clawhub',clawhubUrl='https://clawhub.ai',
                        clawhubPackage='wrong' if {wrong!r} else name,version=version)
    state.write_text(json.dumps(records))
else:
    raise SystemExit(2)
""")
            play = root / 'play.json'
            play.write_text(json.dumps([{
                'hosts': 'localhost', 'connection': 'local', 'gather_facts': False,
                'vars': {
                    'openclaw_gateway_cli': [sys.executable, str(cli)],
                    'openclaw_gateway_user': os.environ['USER'], 'ansible_become': False,
                    'openclaw_gateway_env': {}, 'openclaw_gateway_stock_plugins': [],
                    'openclaw_gateway_upgrade_plugins': upgrade,
                    'openclaw_gateway_customer': {'id': 'demo01'},
                },
                'tasks': [{'ansible.builtin.include_role': {'name': str(ROLE), 'tasks_from': 'plugins'}}],
            }]))
            result = subprocess.run([shutil.which('ansible-playbook'), '-i', 'localhost,', str(play)]
                                    + (['--check'] if check else []), text=True, timeout=75,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            self.assertEqual(result.returncode, 2 if wrong else 0, result.stdout[-2400:])
            if wrong:
                self.assertIn('Require the selected version and publisher', result.stdout)
            return json.loads(state.read_text())

    def test_existing_and_fresh(self):
        wanted = {k: record(k, v) for k, v in targets(CATALOG, RUNTIME).items()}
        old = dict(wanted, **{LOSSLESS: LEGACY})
        self.assertEqual(self.run_role({}), wanted)
        migrated = self.run_role(old)
        self.assertEqual(migrated[LOSSLESS]['version'], '1.3.0')
        self.assertEqual(self.run_role(migrated), wanted)
        stale = dict(wanted, **{BROWSER: record(BROWSER, '0.3.1')})
        self.assertEqual(self.run_role(stale), wanted)
        self.assertEqual(self.run_role({}, upgrade=False), {})
        self.assertEqual(self.run_role(old, upgrade=False), old)
        self.assertEqual(self.run_role(old, check=True), old)
        self.run_role(old, wrong=True)


if __name__ == '__main__':
    unittest.main()
