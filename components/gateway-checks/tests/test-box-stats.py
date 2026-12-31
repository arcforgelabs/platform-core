#!/usr/bin/env python3
"""Box stats: on for every managed box that sends box status.

1. The rendered setup turns on the stock diagnostics-otel plugin, metrics
   only, to Alloy on the box; a box with box_stats or box_status false, and
   an internal profile, get no plugin setting.
2. plugins.yml installs the plugin at the box's own OpenClaw version, only
   when box stats are on (synthetic CLI; no package changes).
The merge and the enforced lock are in test-box-settings.py.
Run: python3 -I tests/test-box-stats.py (Ansible on PATH).
"""
import importlib.util
import json
from pathlib import Path
import unittest

from ansible.parsing.dataloader import DataLoader
from ansible.template import Templar, trust_as_template
import yaml

ROLE = Path(__file__).resolve().parents[2] / 'gateway-setup/ansible/roles/openclaw-gateway'
spec = importlib.util.spec_from_file_location('simulated_cli', Path(__file__).with_name('simulated_cli.py'))
simulated_cli = importlib.util.module_from_spec(spec)
spec.loader.exec_module(simulated_cli)

OTEL = {
    'enabled': True, 'metrics': True, 'traces': False, 'logs': False, 'captureContent': False,
    'protocol': 'http/protobuf', 'endpoint': 'http://127.0.0.1:4318',
    'metricsEndpoint': 'http://127.0.0.1:4318/v1/metrics', 'flushIntervalMs': 60000,
}


def render(customer, profile='customer'):
    values = yaml.safe_load((ROLE / 'defaults/main.yml').read_text()) | yaml.safe_load(
        (ROLE / 'tests/recommended-setup-vars.yml').read_text()) | {
            'openclaw_gateway_customer': customer, 'openclaw_gateway_profile': profile}
    # The real switches read the customer file, as Ansible templates the role defaults.
    for key in ('openclaw_gateway_box_stats', 'openclaw_gateway_meeting_capture', 'openclaw_gateway_desktop'):
        values[key] = trust_as_template(values[key])
    text = (ROLE / 'templates/recommended-setup.json.j2').read_text()
    return json.loads(Templar(loader=DataLoader(), variables=values).template(trust_as_template(text)))


class Render(unittest.TestCase):
    def test_on_by_default_metrics_only_to_alloy_on_the_box(self):
        config = render({'id': 'demo01'})
        self.assertEqual(config['diagnostics'], {'enabled': True, 'otel': OTEL})
        self.assertEqual(config['plugins']['entries']['diagnostics-otel'], {'enabled': True})

    def test_off_with_box_stats_or_box_status_false_and_on_internal_profiles(self):
        for customer, profile in (({'id': 'demo01', 'box_stats': False}, 'customer'),
                                  ({'id': 'demo01', 'box_status': False}, 'customer'),
                                  ({'id': 'internal'}, 'team')):
            with self.subTest(customer=customer, profile=profile):
                config = render(customer, profile)
                self.assertNotIn('diagnostics', config)
                self.assertNotIn('diagnostics-otel', config['plugins']['entries'])


class Install(unittest.TestCase):
    TASKS = [{'ansible.builtin.include_role': {'name': str(ROLE), 'tasks_from': 'plugins'}}]
    SEARCH_INSTALL = [
        'plugins', 'install', 'npm:@openclaw/parallel-plugin@2026.11.2',
        '--force', '--pin', '--no-enable', '--accept-capabilities',
    ]

    def installs(self, box_stats):
        result, calls = simulated_cli.run(self.TASKS, [], extra={
            'openclaw_gateway_box_stats': box_stats, 'openclaw_gateway_meeting_capture': False,
            'openclaw_gateway_lossless_version': '1.2.0'})
        self.assertEqual(result.returncode, 0, result.stdout)
        return [c for c in calls if c[:2] == ['plugins', 'install']]

    def test_installs_the_plugin_at_the_running_version_when_on(self):
        self.assertEqual(self.installs(True), [self.SEARCH_INSTALL, [
            'plugins', 'install', 'npm:@openclaw/diagnostics-otel@2026.11.2',
            '--force', '--pin', '--no-enable', '--accept-capabilities']])

    def test_disabling_box_stats_still_installs_the_search_provider(self):
        self.assertEqual(self.installs(False), [self.SEARCH_INSTALL])


if __name__ == '__main__':
    unittest.main()
