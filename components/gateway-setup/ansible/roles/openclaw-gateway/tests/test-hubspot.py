#!/usr/bin/env python3
"""HubSpot is off by default and, on, installs the reviewed archive and uses a store token."""
import json
from pathlib import Path
import unittest
import yaml
from ansible.parsing.dataloader import DataLoader
from ansible.template import Templar, trust_as_template

ROLE = Path(__file__).resolve().parents[1]
TOKEN = {'source': 'store', 'provider': 'default', 'id': 'HUBSPOT_TOKEN'}


def render(customer):
    values = yaml.safe_load((ROLE / 'defaults/main.yml').read_text()) | yaml.safe_load(
        (ROLE / 'tests/recommended-setup-vars.yml').read_text()) | {'openclaw_gateway_customer': customer}
    values['openclaw_gateway_identity'] = values['openclaw_gateway_identity'] | customer
    for key in ('openclaw_gateway_hubspot', 'openclaw_gateway_meeting_capture', 'openclaw_gateway_limited_access'):
        values[key] = trust_as_template(values[key])
    text = (ROLE / 'templates/recommended-setup.json.j2').read_text()
    return json.loads(Templar(loader=DataLoader(), variables=values).template(trust_as_template(text)))


class HubSpot(unittest.TestCase):
    def test_off_without_the_customer_line(self):
        for customer in ({'id': 'demo01'}, {'id': 'demo01', 'hubspot': False}):
            self.assertNotIn('arcforgelabs-hubspot', render(customer)['plugins']['entries'])

    def test_on_uses_the_protected_store_token(self):
        config = render({'id': 'demo01', 'hubspot': True})
        entry = config['plugins']['entries']['arcforgelabs-hubspot']
        self.assertEqual(entry['enabled'], True)
        self.assertEqual(entry['config']['accessToken'], TOKEN)
        self.assertEqual(entry['config']['webhook'], {
            'clientSecret': {'source': 'store', 'provider': 'default', 'id': 'HUBSPOT_WEBHOOK_SECRET'},
            'publicUrl': 'https://demo01-hooks.example.com',
            'agentId': config['gateway']['roles']['definitions']['member']['agents'][0],
        })
        self.assertNotIn('pat-', json.dumps(config))
        self.assertEqual(config['plugins']['slots'], {'contextEngine': 'lossless-claw', 'memory': 'knowledge'})

    def test_install_runs_only_when_on_and_from_the_packed_archive(self):
        plugins = yaml.safe_load((ROLE / 'tasks/plugins.yml').read_text())
        wire = next(t for t in plugins if t.get('ansible.builtin.import_tasks') == 'hubspot.yml')
        self.assertEqual(wire['when'], 'openclaw_gateway_hubspot | bool')
        tasks = yaml.safe_load((ROLE / 'tasks/hubspot.yml').read_text())
        block = next(t for t in tasks if 'block' in t)
        names = [t['name'] for t in block['block']]
        self.assertLess(names.index('Pack the HubSpot plugin'), names.index('Install the HubSpot plugin archive'))
        install = next(t for t in block['block'] if t['name'] == 'Install the HubSpot plugin archive')
        self.assertIn("'--no-enable'", install['ansible.builtin.command']['argv'])
        self.assertIn('/pkg/', install['ansible.builtin.command']['argv'])
        npm = next(t for t in block['block'] if t['name'] == 'Install the HubSpot build tools from its lockfile')
        self.assertEqual(npm['ansible.builtin.command']['argv'][:3], ['npm', 'ci', '--ignore-scripts'])
        self.assertIn('Remove the HubSpot build folder', [t['name'] for t in block['always']])



class LimitedAccess(unittest.TestCase):
    def test_admins_on_host_members_sandboxed(self):
        config = render({'id': 'demo01', 'login': 'arcforge', 'access': 'limited'})
        self.assertEqual(config['agents']['defaults']['sandbox']['mode'], 'off')
        self.assertEqual(config['agents']['defaults']['sandbox']['docker']['network'], 'bridge')
        roles = config['gateway']['roles']['definitions']
        self.assertEqual(roles['member']['sandbox'], 'required')
        self.assertEqual(roles['observer']['sandbox'], 'required')
        self.assertNotIn('sandbox', roles['administrator'])
        self.assertFalse(config['tools']['elevated']['enabled'])

    def test_every_chat_sandboxed_without_the_line_or_off_arcforge(self):
        for customer in ({'id': 'demo01', 'login': 'arcforge'}, {'id': 'demo01', 'login': 'email_code', 'access': 'limited',
                                                                  'staff': {'emails': ['a@example.com']}}):
            config = render(customer)
            self.assertEqual(config['agents']['defaults']['sandbox']['mode'], 'all')
            self.assertEqual(config['agents']['defaults']['sandbox']['docker']['network'], 'arc-sandbox-web')
            for role in config['gateway']['roles']['definitions'].values():
                self.assertNotIn('sandbox', role)


if __name__ == '__main__':
    unittest.main()
