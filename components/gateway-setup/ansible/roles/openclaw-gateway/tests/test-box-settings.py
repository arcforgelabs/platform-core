#!/usr/bin/env python3
"""Box settings (configuration merge): the role sets only the enforced list.

Runs the real merge in tasks/recommended-setup.yml (every task before the
config is checked and written) with the real lists in defaults/main.yml, on synthetic boxes:
1. a new box gets the whole recommended setup;
2. a box that changed every setting keeps every change, except the enforced
   settings, which go back; the receipt lists exactly those;
3. the switches: Limited Access, model_default plan and the internal profiles;
4. a removed setting is deleted.
This test fails if the role changes any box setting that is not on the
enforced list. No Gateway, network or credentials.
Run: python3 -I tests/test-box-settings.py (Ansible on PATH).
"""
import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import yaml

ROLE = Path(__file__).resolve().parents[1]
LAST = 'Default decisions to Luna on boxes with ClawRouter access'
SYNTHETIC = yaml.safe_load((ROLE / 'tests/recommended-setup-vars.yml').read_text())
SYNTHETIC['openclaw_gateway_identity']['login'] = 'arcforge'
DEFAULTS = yaml.safe_load((ROLE / 'defaults/main.yml').read_text())
ENFORCED = DEFAULTS['openclaw_gateway_enforced_settings']
REMOVED = DEFAULTS['openclaw_gateway_removed_settings']
CUSTOMER = {'id': 'demo01', 'login': 'arcforge', 'hubspot': True, 'build': 'team-cloud',
            'phone': {'number': '+12025550123'}}


def leaves(tree, path=''):
    if isinstance(tree, dict) and tree:
        for key, value in tree.items():
            yield from leaves(value, key if not path else path + '.' + key)
    else:
        yield path, tree


def get(tree, path):
    for key in path.split('.'):
        if not isinstance(tree, dict) or key not in tree:
            return None
        tree = tree[key]
    return tree


def put(tree, path, value):
    keys = path.split('.')
    for key in keys[:-1]:
        tree = tree.setdefault(key, {})
    tree[keys[-1]] = value


def changed(value):
    """A different value of the same kind: what a person might set."""
    if isinstance(value, bool):
        return not value
    if isinstance(value, (int, float)):
        return value + 1
    if isinstance(value, list):
        return ['box-own']
    if isinstance(value, dict):
        return {'box-own': True}
    return 'box-own'


def under(path, roots):
    return any(path == root or path.startswith(root + '.') for root in roots)


class BoxSettings(unittest.TestCase):
    def test_desktop_browser_default_preserves_an_explicit_tool_allowlist(self):
        saved = {'tools': {'allow': ['web_search']}}
        result = self.merge(saved)['want']
        self.assertTrue(result['plugins']['entries']['arcforgelabs-robo-local-browser']['enabled'])
        self.assertEqual(result['tools']['allow'], ['web_search'])
        self.assertNotIn('alsoAllow', result['tools'])

    def merge(self, saved, profile='customer', customer=None, limited=False, box_stats=True, existing_browser=False, existing_tools=False):
        tasks = yaml.safe_load((ROLE / 'tasks/recommended-setup.yml').read_text())
        names = [t.get('name') for t in tasks]
        self.assertIn(LAST, names)
        tasks = tasks[:names.index(LAST) + 1]
        tasks[0]['ansible.builtin.set_fact']['openclaw_gateway_recommended_setup'] = tasks[0][
            'ansible.builtin.set_fact']['openclaw_gateway_recommended_setup'].replace(
            "'recommended-setup.json.j2'", repr(str(ROLE / 'templates/recommended-setup.json.j2')))
        work = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, work)
        (work / '.openclaw').mkdir()
        (work / '.openclaw/openclaw.json').write_text(json.dumps(saved))
        out = work / 'out.json'
        tasks.append({'ansible.builtin.copy': {'dest': str(out), 'content': (
            '{{ {"want": openclaw_gateway_config_want, "reset": openclaw_gateway_box_settings.reset,'
            ' "recommended": openclaw_gateway_recommended_setup} | to_json }}')}})
        customer = CUSTOMER if customer is None else customer
        play = work / 'play.yml'
        play.write_text(yaml.safe_dump([{
            'hosts': 'localhost', 'gather_facts': False,
            'vars': {
                **SYNTHETIC,
                'openclaw_gateway_local_browser_ready': True,
                'openclaw_gateway_home': str(work), 'openclaw_gateway_profile': profile,
                'openclaw_gateway_customer': customer, 'openclaw_gateway_limited_access': limited,
                'openclaw_gateway_seed_existing_sandbox_browser': existing_browser,
                'openclaw_gateway_seed_existing_sandbox_tools': existing_tools,
                'openclaw_gateway_hubspot': bool(customer.get('hubspot')),
                'openclaw_gateway_twilio_account_sid': 'AC00000000000000000000000000000000',
                'openclaw_gateway_update_channel': 'beta', 'openclaw_gateway_meeting_capture': True,
                'openclaw_gateway_box_users': {'users': ['member@example.com'], 'administrators': ['owner@example.com']},
                'openclaw_gateway_has_clawrouter_key': True,
                'openclaw_gateway_box_stats': box_stats,
                **{k: DEFAULTS[k] for k in (
                    'openclaw_gateway_enforced_settings', 'openclaw_gateway_seed_whole',
                    'openclaw_gateway_removed_settings', 'openclaw_gateway_clawrouter_model',
                    'openclaw_gateway_meeting_plugins', 'openclaw_gateway_chrome_path',
                    'openclaw_gateway_clawrouter_audio')}},
            'tasks': tasks}]))
        env = {**os.environ, 'ANSIBLE_LOCALHOST_WARNING': 'false', 'ANSIBLE_NOCOLOR': '1',
               'ANSIBLE_FILTER_PLUGINS': str(ROLE / 'filter_plugins')}
        run = subprocess.run(['ansible-playbook', '-i', 'localhost,', '-c', 'local', str(play)],
                             env=env, text=True, capture_output=True, timeout=60)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        return json.loads(out.read_text())

    def enforced_on(self, switches):
        return [i['path'] for i in ENFORCED if not i.get('when') or i['when'] in switches]

    def test_every_item_has_a_reason(self):
        for item in ENFORCED + REMOVED:
            self.assertTrue(str(item.get('reason', '')).strip(), item['path'])
            self.assertIn(item.get('when'), (None, 'limited_access', 'model_plan', 'internal'), item['path'])

    def test_a_new_box_gets_the_whole_recommended_setup(self):
        out = self.merge({})
        self.assertEqual(out['want'].get('agents', {}).get('defaults', {}).pop('decisionModel'),
                         'clawrouter/openai/gpt-6-luna')
        self.assertEqual(get(out['want'], 'tools.sessions.visibility'), 'agent')
        self.assertEqual(get(out['want'], 'agents.defaults.sandbox.sessionToolsVisibility'), 'all')
        self.assertEqual(get(out['want'], 'tools.web.search'), {'provider': 'parallel-free'})
        self.assertTrue(get(out['want'], 'plugins.entries.parallel.enabled'))
        self.assertIn('browser', get(out['want'], 'tools.sandbox.tools.alsoAllow'))
        self.assertEqual(get(out['want'], 'agents.defaults.sandbox.browser'), {
            'enabled': True, 'image': SYNTHETIC['openclaw_gateway_sandbox_browser_image'],
            'allowHostControl': False, 'headless': False, 'noVncEnabled': True, 'binds': [],
        })
        self.assertEqual(get(out['want'], 'agents.defaults.sandbox.docker.network'), 'arc-sandbox-web')
        self.assertEqual(get(out['want'], 'tools.profile'), 'full')
        self.assertEqual(get(out['want'], 'plugins.entries.skill-workshop.config.autonomous.mode'), 'propose')
        self.assertEqual(out['want'], out['recommended'])
        self.assertEqual(out['reset'], [])

    def test_shell_pilot_does_not_migrate_other_boxes(self):
        stock = {'image': 'openclaw-sandbox:bookworm-slim', 'network': 'none'}
        saved = {'gateway': {'auth': {'mode': 'trusted-proxy'}},
                 'agents': {'defaults': {'sandbox': {'backend': 'docker', 'docker': stock}}}}
        other = self.merge(saved, existing_browser=True)['want']
        self.assertEqual(get(other, 'agents.defaults.sandbox.docker'), stock)
        self.assertIsNone(get(other, 'tools.profile'))
        pilot = self.merge(saved, existing_browser=True, existing_tools=True)['want']
        self.assertEqual(get(pilot, 'agents.defaults.sandbox.docker.network'), 'arc-sandbox-web')
        self.assertEqual(get(pilot, 'agents.defaults.sandbox.docker.image'), SYNTHETIC['openclaw_gateway_sandbox_image'])
        self.assertEqual(get(pilot, 'tools.profile'), 'full')
        self.assertFalse(get(pilot, 'tools.elevated.enabled'))
        self.assertTrue(get(pilot, 'agents.defaults.sandbox.browser.noVncEnabled'))

    def test_limited_tools_keep_role_boundaries(self):
        saved = {'gateway': {'auth': {'mode': 'trusted-proxy'}},
                 'agents': {'defaults': {'sandbox': {'docker': {'network': 'bridge'}}}}}
        other = self.merge(saved, limited=True)['want']
        self.assertEqual(get(other, 'agents.defaults.sandbox.docker.network'), 'bridge')
        want = self.merge(saved, limited=True, existing_tools=True, existing_browser=True)['want']
        self.assertEqual(get(want, 'agents.defaults.sandbox.docker.network'), 'arc-sandbox-web')
        self.assertEqual(get(want, 'agents.defaults.sandbox.mode'), 'off')
        for role in ('member', 'observer'):
            self.assertEqual(get(want, f'gateway.roles.definitions.{role}.sandbox'), 'required')
        self.assertTrue(get(want, 'agents.defaults.sandbox.browser.noVncEnabled'))
        self.assertFalse(get(want, 'tools.elevated.enabled'))
        self.assertEqual(get(want, 'tools.profile'), 'full')

    def test_a_box_can_disable_search_and_the_browser(self):
        saved = {
            'tools': {'web': {'search': {'enabled': False}},
                      'sandbox': {'tools': {'alsoAllow': ['group:web']}}},
            'agents': {'defaults': {'sandbox': {'browser': {'enabled': False}}}},
            'plugins': {'entries': {'parallel': {'enabled': False}}},
        }
        out = self.merge(saved)['want']
        self.assertEqual(get(out, 'tools.web.search'), {'enabled': False})
        self.assertEqual(get(out, 'agents.defaults.sandbox.browser'), {'enabled': False})
        self.assertEqual(get(out, 'tools.sandbox.tools.alsoAllow'), ['group:web'])
        self.assertFalse(get(out, 'plugins.entries.parallel.enabled'))

    def test_existing_gateway_browser_opt_in_preserves_saved_tool_choices(self):
        saved = {
            'gateway': {'auth': {'mode': 'trusted-proxy'}},
            'tools': {'sandbox': {'tools': {'alsoAllow': ['group:web'], 'deny': ['gateway']}}},
        }
        ordinary = self.merge(saved)['want']
        self.assertIsNone(get(ordinary, 'agents.defaults.sandbox.browser'))
        self.assertEqual(get(ordinary, 'tools.sandbox.tools.alsoAllow'), ['group:web'])

        pilot = self.merge(saved, existing_browser=True)['want']
        self.assertTrue(get(pilot, 'agents.defaults.sandbox.browser.enabled'))
        self.assertEqual(get(pilot, 'tools.sandbox.tools.alsoAllow'), ['group:web', 'browser'])
        self.assertEqual(get(pilot, 'tools.sandbox.tools.deny'), ['gateway'])

        put(pilot, 'agents.defaults.sandbox.browser.enabled', False)
        put(pilot, 'tools.sandbox.tools.alsoAllow', ['group:web'])
        second = self.merge(pilot, existing_browser=True)['want']
        self.assertFalse(get(second, 'agents.defaults.sandbox.browser.enabled'))
        self.assertEqual(get(second, 'tools.sandbox.tools.alsoAllow'), ['group:web'])

    def test_browser_default_does_not_break_a_saved_non_docker_backend(self):
        for path in ('agents.defaults.sandbox.backend', 'agents.entries.helper.sandbox.backend'):
            with self.subTest(path=path):
                saved = {}
                put(saved, path, 'ssh')
                merged = self.merge(saved, existing_browser=True)['want']
                self.assertEqual(get(merged, path), 'ssh')
                self.assertIsNone(get(merged, 'agents.defaults.sandbox.browser'))
                self.assertNotIn('browser', get(merged, 'tools.sandbox.tools.alsoAllow'))

    def test_session_visibility_fills_missing_values_and_keeps_explicit_values(self):
        for saved, expected in (({}, 'agent'), ({'visibility': 'self'}, 'self')):
            with self.subTest(saved=saved):
                out = self.merge({'tools': {'sessions': saved}})
                self.assertEqual(get(out['want'], 'tools.sessions.visibility'), expected)
                self.assertNotIn('tools.sessions.visibility', out['reset'])

    def test_sandbox_session_tool_visibility_respects_explicit_settings(self):
        path = 'agents.defaults.sandbox.sessionToolsVisibility'
        for saved, expected in (({}, 'all'), ({'sessionToolsVisibility': 'spawned'}, 'spawned')):
            with self.subTest(saved=saved):
                out = self.merge({'agents': {'defaults': {'sandbox': saved}}})
                self.assertEqual(get(out['want'], path), expected)
                self.assertNotIn(path, out['reset'])

    def check_changed_box(self, switches, **kwargs):
        recommended = self.merge({}, **kwargs)['recommended']
        saved = copy.deepcopy(recommended)
        for path, value in leaves(recommended):
            put(saved, path, changed(value))
        saved['box-own-setting'] = {'kept': True}
        saved['agents']['defaults']['decisionModel'] = 'box-own'
        out = self.merge(saved, **kwargs)
        enforced = self.enforced_on(switches)
        for path, value in leaves(saved):
            if under(path, enforced):
                continue
            self.assertEqual(get(out['want'], path), value, 'the role changed a box setting not on the list: ' + path)
        for path in enforced:
            if get(recommended, path) is not None:
                self.assertEqual(get(out['want'], path), get(recommended, path), path)
        rendered = [p for p in enforced if get(recommended, p) is not None]
        self.assertEqual(sorted(out['reset']), sorted(rendered))
        self.assertEqual(sorted(p for p, _ in leaves(out['want']) if not under(p, enforced)),
                         sorted(p for p, _ in leaves(saved) if not under(p, enforced)))
        return out

    def test_a_changed_box_keeps_everything_but_the_enforced_settings(self):
        out = self.check_changed_box(set())
        self.assertIn('gateway.auth', out['reset'])
        self.assertIn('storage.locations.offsite', out['reset'])
        self.assertIn('agents.defaults.sandbox.docker.image', out['reset'])
        self.assertIn('browser.executablePath', out['reset'])
        self.assertIn('diagnostics.otel', out['reset'])
        self.assertEqual(out['want']['agents']['defaults']['sandbox']['mode'], 'box-own')
        self.assertEqual(out['want']['tools']['sandbox']['tools']['alsoAllow'], ['box-own'])
        self.assertEqual(out['want']['tools']['elevated']['enabled'], True)
        self.assertEqual(out['want']['memory']['search']['sources'], ['box-own'])

    def test_limited_access_enforces_the_role_sandbox(self):
        out = self.check_changed_box({'limited_access'}, limited=True)
        self.assertEqual(out['want']['agents']['defaults']['sandbox']['mode'], 'off')
        self.assertEqual(out['want']['gateway']['roles']['definitions']['member']['sandbox'], 'required')

    def test_model_default_plan_enforces_the_model(self):
        out = self.check_changed_box({'model_plan'}, customer={**CUSTOMER, 'model_default': 'plan'})
        self.assertEqual(out['want']['agents']['defaults']['model'], {'primary': 'clawrouter/openai/gpt-6-luna'})

    def test_internal_profiles_enforce_roles_and_memory(self):
        for profile in ('team', 'maintenance'):
            with self.subTest(profile=profile):
                out = self.check_changed_box({'internal'}, profile=profile, customer={'id': 'internal'})
                self.assertEqual(out['want']['memory'], {'search': {'sources': ['memory'], 'rememberAcrossConversations': False}})
                self.assertEqual(out['want']['gateway']['roles']['default'], 'unassigned')

    def test_box_stats_stay_metrics_only_to_alloy_on_the_box(self):
        recommended = self.merge({})['recommended']
        otel = recommended['diagnostics']['otel']
        self.assertEqual(otel, {
            'enabled': True, 'metrics': True, 'traces': False, 'logs': False, 'captureContent': False,
            'protocol': 'http/protobuf', 'endpoint': 'http://127.0.0.1:4318',
            'metricsEndpoint': 'http://127.0.0.1:4318/v1/metrics', 'flushIntervalMs': 60000})
        saved = {'diagnostics': {'enabled': False, 'flags': ['box-own'], 'otel': {
            'enabled': True, 'traces': True, 'logs': True, 'captureContent': True,
            'endpoint': 'https://synthetic.invalid', 'tracesEndpoint': 'https://synthetic.invalid/t',
            'headers': {'authorization': 'SYNTHETIC'}, 'metricNamePrefix': 'box.'}},
            'plugins': {'entries': {'diagnostics-otel': {'enabled': False}}}}
        out = self.merge(saved)
        self.assertEqual(out['want']['diagnostics']['otel'], otel)
        self.assertTrue(out['want']['diagnostics']['enabled'])
        self.assertEqual(out['want']['diagnostics']['flags'], ['box-own'])
        self.assertTrue(out['want']['plugins']['entries']['diagnostics-otel']['enabled'])

    def test_a_box_without_box_stats_gets_no_plugin_setting(self):
        out = self.merge({}, box_stats=False)
        self.assertNotIn('diagnostics', out['want'])
        self.assertNotIn('diagnostics-otel', out['want']['plugins']['entries'])

    def test_a_removed_setting_is_deleted(self):
        saved = {'plugins': {'entries': {'voice-call': {'config': {'skipSignatureVerification': True}}}}}
        out = self.merge(saved)
        self.assertNotIn('skipSignatureVerification', out['want']['plugins']['entries']['voice-call']['config'])
        self.assertIn('plugins.entries.voice-call.config.skipSignatureVerification', out['reset'])


if __name__ == '__main__':
    unittest.main()
