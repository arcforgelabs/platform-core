#!/usr/bin/env python3
"""Exercise the real read-only acceptance guard on synthetic saved configurations.

Uses Ansible rather than reimplementing its inheritance/template semantics.
No Gateway, package install, network, credentials or production file access.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROLE = Path(__file__).resolve().parents[1]


class MemoryScope(unittest.TestCase):
    def test_cold_storage_guard(self):
        # name, cold, sources, agents, remember, DM scope, legacy roster, accepted
        cases = [
            ('notes with cold storage', True, ['memory'], {}, None, 'per-channel-peer', False, True),
            ('sessions without cold storage', False, ['memory', 'sessions'], {}, None, 'per-channel-peer', False, True),
            ('stock sources with isolation', True, None, {}, None, 'per-channel-peer', False, True),
            ('sessions with cold storage', True, ['memory', 'sessions'], {}, None, 'per-channel-peer', False, False),
            ('agent source override', True, ['memory'],
             {'arc': {'memory': {'search': {'sources': ['sessions']}}}}, None, 'per-channel-peer', False, False),
            ('implicit global session source', True, ['memory'], {}, True, 'per-channel-peer', False, False),
            ('implicit agent session source', True, ['memory'],
             {'arc': {'memory': {'search': {'rememberAcrossConversations': True}}}}, False, 'per-channel-peer', False, False),
            ('personal default implies sessions', True, ['memory'], {}, None, 'main', False, False),
            ('explicit false defeats personal default', True, ['memory'], {}, False, 'main', False, True),
            ('binding isolation defeats personal default', True, ['memory'], {}, None, 'main-with-binding', False, True),
            ('retired roster requires migration', True, ['memory'], {}, False, 'per-channel-peer', True, False),
        ]
        ansible = shutil.which('ansible-playbook')
        self.assertIsNotNone(ansible, 'ansible-playbook is required')
        with tempfile.TemporaryDirectory(prefix='memory-scope-') as tmp:
            home = Path(tmp)
            (home / '.openclaw').mkdir()
            playbook = home / 'check.json'
            playbook.write_text(json.dumps([{
                'hosts': 'localhost', 'gather_facts': False,
                'vars': {'openclaw_gateway_home': str(home), 'openclaw_gateway_profile': 'maintenance',
                         'openclaw_gateway_user': 'synthetic', 'ansible_become': False},
                'tasks': [{'ansible.builtin.import_tasks': str(ROLE / 'tasks/checks.yml')}],
            }]))
            for name, cold, sources, agents, remember, scope, legacy, accepted in cases:
                with self.subTest(name=name):
                    config = {'session': {'dmScope': scope, 'maintenance': {'coldStorage': {'enabled': cold}}},
                              'agents': {'entries': agents},
                              'gateway': {'auth': {'token': 'SYNTHETIC-MUST-NOT-APPEAR'}}}
                    search = {'experimental': {'sessionMemory': True}}
                    if sources is not None:
                        search['sources'] = sources
                    if remember is not None:
                        search['rememberAcrossConversations'] = remember
                    config['memory'] = {'search': search}
                    if scope == 'main-with-binding':
                        config['session']['dmScope'] = 'main'
                        config['bindings'] = [{'session': {'dmScope': 'per-channel-peer'}}]
                    if legacy:
                        config['agents']['list'] = [{'id': 'arc', 'memory': {'search': {'sources': ['sessions']}}}]
                    saved = json.dumps(config)
                    config_file = home / '.openclaw/openclaw.json'
                    config_file.write_text(saved)
                    env = dict(os.environ, ANSIBLE_NOCOLOR='1', ANSIBLE_LOCALHOST_WARNING='false')
                    run = subprocess.run([ansible, '-i', 'localhost,', '-c', 'local', str(playbook),
                                          '--tags', 'memory-scope'], env=env, text=True,
                                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=40)
                    self.assertNotIn('SYNTHETIC-MUST-NOT-APPEAR', run.stdout)
                    self.assertEqual(config_file.read_text(), saved, 'Guard must be read-only')
                    if accepted:
                        self.assertEqual(run.returncode, 0, run.stdout)
                    else:
                        self.assertNotEqual(run.returncode, 0, 'Unsafe combination was accepted: ' + name)
                        guard = ('Reject a retired agents.list roster' if legacy
                                 else 'Reject session memory with transcript cold storage')
                        self.assertIn(guard, run.stdout, 'Must fail at the policy assertion, not setup')
                        self.assertIn('failed=1', run.stdout)
                    if not legacy:
                        # On a customer box the owner chooses the memory scope.
                        customer = subprocess.run(
                            [ansible, '-i', 'localhost,', '-c', 'local', str(playbook), '--tags', 'memory-scope',
                             '-e', 'openclaw_gateway_profile=customer'], env=env, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=40)
                        self.assertEqual(customer.returncode, 0, customer.stdout)
                        self.assertNotIn('SYNTHETIC-MUST-NOT-APPEAR', customer.stdout)
                        self.assertEqual('Note: this box indexes' in customer.stdout, not accepted, name)


if __name__ == '__main__':
    unittest.main()
