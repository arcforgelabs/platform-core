#!/usr/bin/env python3
"""The agent-wide sandbox mode is a first default (user configuration policy).

Runs the real first tasks of tasks/recommended-setup.yml up to the merge (box
settings, defaults/main.yml) on synthetic saved configurations:
1. a box with no sandbox mode gets the recommended mode (all);
2. a box whose person turned the sandbox off keeps off, and the other
   recommended sandbox settings still apply;
3. a box's own sandbox tool list (skill_library) is its own and stays
   exactly as saved; a box with none, or null, gets the recommended list;
4. the sandbox tool list is not an enforced setting: an owner who adds the
   gateway tool keeps it (stock OpenClaw denies it in a sandbox by default).
No Gateway, network or credentials. Run: python3 -I tests/test-sandbox-choice.py (Ansible on PATH).
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import yaml

ROLE = Path(__file__).resolve().parents[1]
LAST = "Default decisions to Luna on boxes with ClawRouter access"


class SandboxChoice(unittest.TestCase):
    def want(self, saved, has_key=True, customer=None, limited=None):
        tasks = yaml.safe_load((ROLE / 'tasks/recommended-setup.yml').read_text())
        names = [t.get('name') for t in tasks]
        self.assertIn(LAST, names)
        work = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, work)
        (work / '.openclaw').mkdir()
        (work / '.openclaw/openclaw.json').write_text(json.dumps(saved))
        tasks = tasks[:names.index(LAST) + 1]
        tasks[0]['ansible.builtin.set_fact']['openclaw_gateway_recommended_setup'] = tasks[0][
            'ansible.builtin.set_fact']['openclaw_gateway_recommended_setup'].replace(
            "'recommended-setup.json.j2'", repr(str(ROLE / 'templates/recommended-setup.json.j2')))
        out = work / 'want.json'
        tasks.append({'ansible.builtin.copy': {'dest': str(out), 'content': '{{ openclaw_gateway_config_want | to_json }}'}})
        defaults = yaml.safe_load((ROLE / 'defaults/main.yml').read_text())
        play = work / 'play.yml'
        play.write_text(yaml.safe_dump([{
            'hosts': 'localhost', 'gather_facts': False,
            'vars_files': [str(ROLE / 'tests/recommended-setup-vars.yml')],
            'vars': {'openclaw_gateway_home': str(work), 'openclaw_gateway_has_clawrouter_key': has_key,
                     **{k: defaults[k] for k in ('openclaw_gateway_enforced_settings', 'openclaw_gateway_seed_whole',
                                                 'openclaw_gateway_removed_settings', 'openclaw_gateway_profile')},
                     'openclaw_gateway_clawrouter_model': defaults['openclaw_gateway_clawrouter_model'],
                     'openclaw_gateway_clawrouter_audio': defaults['openclaw_gateway_clawrouter_audio'],
                     **({'openclaw_gateway_customer': customer} if customer is not None else {}),
                     **({'openclaw_gateway_limited_access': limited} if limited is not None else {})},
            'tasks': tasks}]))
        env = {**os.environ, 'ANSIBLE_LOCALHOST_WARNING': 'false', 'ANSIBLE_NOCOLOR': '1',
               'ANSIBLE_FILTER_PLUGINS': str(ROLE / 'filter_plugins')}
        run = subprocess.run(['ansible-playbook', '-i', 'localhost,', '-c', 'local', str(play)],
                             env=env, text=True, capture_output=True, timeout=60)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        return json.loads(out.read_text())

    def test_a_box_with_no_mode_gets_the_recommended_mode(self):
        want = self.want({'gateway': {'auth': {}}})
        self.assertEqual(want['agents']['defaults']['sandbox']['mode'], 'all')

    def test_a_box_that_turned_the_sandbox_off_keeps_it_off(self):
        saved = {'gateway': {'auth': {}}, 'agents': {'defaults': {'sandbox': {'mode': 'off'}}}}
        sandbox = self.want(saved)['agents']['defaults']['sandbox']
        self.assertEqual(sandbox['mode'], 'off')
        self.assertEqual(sandbox['scope'], 'session')
        self.assertEqual(sandbox['backend'], 'docker')

    def test_a_box_keeps_its_own_sandbox_tool_list(self):
        floor = self.want({'gateway': {'auth': {}}})['tools']['sandbox']['tools']['alsoAllow']
        self.assertIn('skill_workshop', floor)
        saved = {'gateway': {'auth': {}}, 'tools': {'sandbox': {'tools': {'alsoAllow': ['group:web', 'skill_library']}}}}
        allow = self.want(saved)['tools']['sandbox']['tools']['alsoAllow']
        self.assertEqual(allow, ['group:web', 'skill_library'])
        saved = {'gateway': {'auth': {}}, 'tools': {'sandbox': {'tools': {'alsoAllow': None}}}}
        self.assertEqual(self.want(saved)['tools']['sandbox']['tools']['alsoAllow'], floor)

    def test_the_sandbox_tool_list_is_the_owners_choice(self):
        saved = {'gateway': {'auth': {}}, 'tools': {'sandbox': {'tools': {'alsoAllow': ['gateway', 'skill_library']}}}}
        self.assertEqual(self.want(saved)['tools']['sandbox']['tools']['alsoAllow'], ['gateway', 'skill_library'])

if __name__ == '__main__':
    unittest.main()
