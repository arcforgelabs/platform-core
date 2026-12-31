#!/usr/bin/env python3
"""The plan's routing default model (routing policy).

Runs the real first tasks of tasks/recommended-setup.yml (build, read, merge,
Luna decisions) on synthetic saved configurations:
1. a box with its router key and no default model gets the plan's default;
2. a default model the box already has stays;
3. a box with no router key gets no default model;
4. a box whose file says model_default: plan takes the plan's default over its own;
5. router dictation (tools.media) is a first default: the box's own settings stay.
No Gateway, network or credentials. Run: python3 -I tests/test-default-model.py (Ansible on PATH).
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


class DefaultModel(unittest.TestCase):
    def want(self, saved, has_key=True, customer=None):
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
                     **({'openclaw_gateway_customer': customer} if customer is not None else {})},
            'tasks': tasks}]))
        env = {**os.environ, 'ANSIBLE_LOCALHOST_WARNING': 'false', 'ANSIBLE_NOCOLOR': '1',
               'ANSIBLE_FILTER_PLUGINS': str(ROLE / 'filter_plugins')}
        run = subprocess.run(['ansible-playbook', '-i', 'localhost,', '-c', 'local', str(play)],
                             env=env, text=True, capture_output=True, timeout=60)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        return json.loads(out.read_text())

    def test_a_box_with_no_model_gets_the_plan_default(self):
        want = self.want({'gateway': {'auth': {}}})
        self.assertEqual(want['agents']['defaults']['model'], {'primary': 'clawrouter/openai/gpt-6-luna'})
        self.assertEqual(want['agents']['defaults']['decisionModel'], 'clawrouter/openai/gpt-6-luna')

    def test_existing_decision_choice_or_explicit_disable_stays(self):
        for choice in ('google/gemini-decision-1', ''):
            with self.subTest(choice=choice):
                saved = {'gateway': {'auth': {}}, 'agents': {'defaults': {'decisionModel': choice}}}
                self.assertEqual(self.want(saved)['agents']['defaults']['decisionModel'], choice)

    def test_a_model_the_box_has_stays(self):
        mine = {'primary': 'clawrouter/openai/gpt-6-sol', 'fallbacks': ['clawrouter/openai/gpt-6-luna']}
        want = self.want({'gateway': {'auth': {}}, 'agents': {'defaults': {'model': mine}}})
        self.assertEqual(want['agents']['defaults']['model'], mine)

    def test_model_default_plan_replaces_the_box_model(self):
        old = {'primary': 'openai/gpt-5.5'}
        saved = {'gateway': {'auth': {}}, 'agents': {'defaults': {'model': old}}}
        want = self.want(saved, customer={'id': 'demo01', 'model_default': 'plan'})
        self.assertEqual(want['agents']['defaults']['model'], {'primary': 'clawrouter/openai/gpt-6-luna'})
        self.assertEqual(self.want(saved, customer={'id': 'demo01', 'model_default': 'own'})['agents']['defaults']['model'], old)
        self.assertEqual(self.want(saved, customer={'id': 'demo01'})['agents']['defaults']['model'], old)

    def test_a_box_with_no_router_key_gets_no_model(self):
        want = self.want({'gateway': {'auth': {}}}, has_key=False)
        self.assertNotIn('decisionModel', want['agents']['defaults'])
        self.assertNotIn('model', want['agents']['defaults'])
        self.assertNotIn('media', want['tools'])

    def test_router_dictation_is_a_first_default(self):
        want = self.want({'gateway': {'auth': {}}})
        self.assertEqual(want['tools']['media'], {
            'models': [{'provider': 'clawrouter', 'model': 'gpt-4o-transcribe', 'capabilities': ['audio']}],
            'audio': {'enabled': True}})
        mine = {'models': [{'provider': 'openai', 'model': 'gpt-4o-mini-transcribe', 'capabilities': ['audio']}]}
        want = self.want({'gateway': {'auth': {}}, 'tools': {'media': mine, 'profile': 'full'}})
        self.assertEqual(want['tools']['media'], mine)


if __name__ == '__main__':
    unittest.main()
