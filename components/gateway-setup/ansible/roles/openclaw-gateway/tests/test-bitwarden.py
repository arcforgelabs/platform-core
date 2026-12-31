#!/usr/bin/env python3
"""Bitwarden autofill is off by default and, on, installs the reviewed archive and the pinned bw CLI."""
import json
from pathlib import Path
import unittest
import yaml
from ansible.parsing.dataloader import DataLoader
from ansible.template import Templar, trust_as_template

ROLE = Path(__file__).resolve().parents[1]
ID = 'arcforgelabs-bitwarden-autofill'


def render(customer):
    values = yaml.safe_load((ROLE / 'defaults/main.yml').read_text()) | yaml.safe_load(
        (ROLE / 'tests/recommended-setup-vars.yml').read_text()) | {'openclaw_gateway_customer': customer}
    values['openclaw_gateway_identity'] = values['openclaw_gateway_identity'] | customer
    for key in ('openclaw_gateway_hubspot', 'openclaw_gateway_bitwarden', 'openclaw_gateway_meeting_capture',
                'openclaw_gateway_limited_access', 'openclaw_gateway_bitwarden_cli_prefix'):
        values[key] = trust_as_template(values[key])
    text = (ROLE / 'templates/recommended-setup.json.j2').read_text()
    return json.loads(Templar(loader=DataLoader(), variables=values).template(trust_as_template(text)))


class Bitwarden(unittest.TestCase):
    def test_off_without_the_customer_line(self):
        for customer in ({'id': 'demo01'}, {'id': 'demo01', 'bitwarden': False}):
            self.assertNotIn(ID, render(customer)['plugins']['entries'])

    def test_on_is_member_mode_with_the_card_and_store_refs(self):
        entry = render({'id': 'demo01', 'bitwarden': True})['plugins']['entries'][ID]
        self.assertTrue(entry['enabled'])
        config = entry['config']
        self.assertEqual((config['mode'], config['approval']), ('member', 'ask'))
        self.assertEqual(config['member']['command'], '/home/openclaw/.arcforge/bitwarden-cli/bin/bw')
        for field, ref in (('clientId', 'BW_CLIENTID'), ('clientSecret', 'BW_CLIENTSECRET'), ('masterPassword', 'BW_PASSWORD')):
            self.assertEqual(config['member'][field], {'source': 'store', 'provider': 'default', 'id': ref})

    def test_install_runs_only_when_on_from_the_packed_archive_and_pins_bw(self):
        plugins = yaml.safe_load((ROLE / 'tasks/plugins.yml').read_text())
        wire = next(t for t in plugins if t.get('ansible.builtin.import_tasks') == 'bitwarden.yml')
        self.assertEqual(wire['when'], 'openclaw_gateway_bitwarden | bool')
        tasks = yaml.safe_load((ROLE / 'tasks/bitwarden.yml').read_text())
        cli = next(t for t in tasks if t['name'] == 'Install the pinned Bitwarden CLI in its own prefix')
        self.assertIn('@bitwarden/cli@{{ openclaw_gateway_bitwarden_cli_version }}', cli['ansible.builtin.command']['argv'])
        block = next(t for t in tasks if 'block' in t)
        install = next(t for t in block['block'] if t['name'] == 'Install the Bitwarden autofill plugin archive')
        self.assertIn("'--no-enable'", install['ansible.builtin.command']['argv'])
        self.assertIn('Remove the Bitwarden autofill build folder', [t['name'] for t in block['always']])



if __name__ == '__main__':
    unittest.main()
