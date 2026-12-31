#!/usr/bin/env python3
"""Meeting capture is off by default and, on, renders captions-only settings."""
import json
from pathlib import Path
import unittest
import yaml
from ansible.parsing.dataloader import DataLoader
from ansible.template import Templar, trust_as_template

ROLE = Path(__file__).resolve().parents[1]
IDS = ['zoom-meetings', 'teams-meetings', 'google-meet']


def render(customer):
    values = yaml.safe_load((ROLE / 'defaults/main.yml').read_text()) | yaml.safe_load(
        (ROLE / 'tests/recommended-setup-vars.yml').read_text()) | {'openclaw_gateway_customer': customer}
    values['openclaw_gateway_meeting_capture'] = trust_as_template(values['openclaw_gateway_meeting_capture'])
    values['openclaw_gateway_desktop'] = trust_as_template(values['openclaw_gateway_desktop'])
    text = (ROLE / 'templates/recommended-setup.json.j2').read_text()
    return json.loads(Templar(loader=DataLoader(), variables=values).template(trust_as_template(text)))


class MeetingCapture(unittest.TestCase):
    def test_off_without_the_customer_line(self):
        for customer in ({'id': 'demo01', 'desktop': False}, {'id': 'demo01', 'meeting_capture': False, 'desktop': False}):
            config = render(customer)
            self.assertEqual(config['browser'], {'extensionRelay': {'allowLegacyAuth': False}})
            for plugin in IDS:
                self.assertNotIn(plugin, config['plugins']['entries'])

    def test_on_is_captions_only(self):
        config = render({'id': 'demo01', 'meeting_capture': True, 'desktop': False})
        self.assertEqual(config['browser'], {'executablePath': '/usr/bin/google-chrome-stable', 'headless': True,
                                             'extensionRelay': {'allowLegacyAuth': False}})
        self.assertFalse(render({'id': 'demo01', 'meeting_capture': True})['browser']['headless'])
        for plugin in IDS:
            self.assertEqual(config['plugins']['entries'][plugin], {'enabled': True, 'config': {'defaultMode': 'transcribe'}})
        self.assertNotIn('media', config['tools'])
        self.assertEqual(config['plugins']['slots'], {'contextEngine': 'lossless-claw', 'memory': 'knowledge'})



if __name__ == '__main__':
    unittest.main()
