#!/usr/bin/env python3
"""Owner regression for email/profile role reconciliation, not upstream RPC proof."""
import contextlib
import importlib.util
import io
import json
import sqlite3
import tempfile
import types
from unittest import mock
from pathlib import Path
import unittest

path = Path(__file__).resolve().parents[1] / 'files/provision-staff-roles.py'
spec = importlib.util.spec_from_file_location('provision_staff_roles', path)
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)
IDENTITY = {'staff': {'emails': ['member@example.org', 'admin@example.org']}, 'support_email': 'admin@example.org'}
PROFILES = [
    {'id': 'gateway-owner', 'emails': [], 'role': None},
    {'id': 'member-id', 'emails': ['member@example.org'], 'role': None},
    {'id': 'admin-id', 'emails': ['admin@example.org'], 'role': None},
    {'id': 'former-id', 'emails': ['former@example.org'], 'role': 'administrator'},
]


class StaffRoles(unittest.TestCase):
    def test_explicit_role_grants_and_stale_revocation_preserve_system_owner(self):
        self.assertEqual(owner.assignments(IDENTITY, PROFILES), {
            'member-id': 'member', 'admin-id': 'administrator', 'former-id': 'unassigned',
        })

    def test_console_box_administrators_get_the_administrator_role(self):
        identity = IDENTITY | {'administrators': ['member@example.org']}
        self.assertEqual(owner.assignments(identity, PROFILES), {
            'member-id': 'administrator', 'admin-id': 'administrator', 'former-id': 'unassigned',
        })

    def test_private_rpc_never_puts_owner_credential_in_argv_or_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); state = home / '.openclaw'; state.mkdir()
            (state / 'openclaw.json').write_text(json.dumps({'gateway': {
                'mode': 'local', 'bind': 'loopback', 'roles': {'default': 'unassigned'},
                'auth': {'trustedProxy': {'allowUsers': IDENTITY['staff']['emails']}},
            }}))
            credential = 'SYNTHETIC-OWNER-CREDENTIAL'
            (state.parent / '.arcforge').mkdir(); (state.parent / '.arcforge' / 'secrets.json').write_text(json.dumps({'gateway': {'password': credential}}))
            profiles = [dict(p) for p in PROFILES]

            def rpc(command, **kwargs):
                self.assertNotIn(credential, json.dumps(command))
                self.assertEqual(kwargs['env']['OPENCLAW_GATEWAY_PASSWORD'], credential)
                self.assertIn('--expect-url', command)
                self.assertNotIn('--url', command)
                if 'users.setRole' in command:
                    params = json.loads(command[-1])
                    person = next(p for p in profiles if p['id'] == params['profileId'])
                    person['role'] = params['role']
                    result = {'profile': person}
                else:
                    result = {'profiles': profiles}
                return types.SimpleNamespace(returncode=0, stdout=json.dumps(result).encode())

            output = io.StringIO()
            with mock.patch.object(owner.Path, 'home', return_value=home), \
                    mock.patch.object(owner.sys, 'stdin', io.StringIO(json.dumps(IDENTITY))), \
                    mock.patch.object(owner.subprocess, 'run', side_effect=rpc), contextlib.redirect_stdout(output):
                owner.main()
            self.assertNotIn(credential, output.getvalue())

    ROSTER = {'administrators': ['owner@example.com'], 'users': ['staff@example.com', 'later@example.com'],
              'support_email': 'support@example.org'}
    BOX_PROFILES = [
        {'id': 'gateway-owner', 'emails': [], 'role': None},
        {'id': 'owner-id', 'emails': ['Owner@example.com'], 'role': None},
        {'id': 'staff-id', 'emails': ['staff@example.com'], 'role': 'administrator'},
        {'id': 'gone-id', 'emails': ['gone@example.com'], 'role': 'member'},
        {'id': 'old-id', 'emails': ['owner@example.com'], 'role': None, 'mergedInto': 'owner-id'},
    ]

    def test_a_box_gives_console_roles_to_people_who_signed_in(self):
        self.assertEqual(owner.box_assignments(self.ROSTER, self.BOX_PROFILES), {
            'owner-id': 'administrator', 'staff-id': 'member', 'gone-id': 'observer',
        })

    def run_box(self, profiles, allow=None, roster=None, default='member'):
        calls = []
        roster = roster or self.ROSTER
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); state = home / '.openclaw'; state.mkdir()
            allow = allow or sorted(roster['users'] + roster['administrators'])
            (state / 'openclaw.json').write_text(json.dumps({'gateway': {
                'mode': 'local', 'bind': 'loopback', 'roles': {'default': default},
                'auth': {'trustedProxy': {'allowUsers': allow}},
            }}))
            (home / '.arcforge').mkdir(); (home / '.arcforge' / 'secrets.json').write_text(json.dumps({'gateway': {'password': 'x'}}))
            roster_file = home / 'roster.json'; roster_file.write_text(json.dumps(roster))

            def rpc(command, **kwargs):
                calls.append(command)
                if 'users.setRole' in command:
                    params = json.loads(command[-1])
                    person = next(p for p in profiles if p['id'] == params['profileId'])
                    person['role'] = params['role']
                    return types.SimpleNamespace(returncode=0, stdout=json.dumps({'profile': person}).encode())
                return types.SimpleNamespace(returncode=0, stdout=json.dumps({'profiles': profiles}).encode())

            output = io.StringIO()
            with mock.patch.object(owner.Path, 'home', return_value=home), \
                    mock.patch.object(owner.subprocess, 'run', side_effect=rpc), contextlib.redirect_stdout(output):
                owner.main(['--box-roster', str(roster_file)])
        return calls, output.getvalue()

    def test_a_box_run_sets_changed_roles_once_and_then_does_nothing(self):
        profiles = [dict(p) for p in self.BOX_PROFILES]
        calls, out = self.run_box(profiles)
        set_calls = [json.loads(c[-1]) for c in calls if 'users.setRole' in c]
        self.assertEqual(set_calls[0], {'profileId': 'gone-id', 'role': 'observer'}, 'revoke first')
        self.assertEqual(sorted((c['profileId'], c['role']) for c in set_calls),
                         [('gone-id', 'observer'), ('owner-id', 'administrator'), ('staff-id', 'member')])
        self.assertIn('PASS: 3 box roles set', out)
        calls, out = self.run_box(profiles)
        self.assertEqual([c for c in calls if 'users.setRole' in c], [], 'no change: no setRole, no disconnect')
        self.assertEqual(out, '')

    def test_a_box_run_refuses_when_admission_and_roster_disagree(self):
        with self.assertRaises(ValueError):
            self.run_box([dict(p) for p in self.BOX_PROFILES], allow=['someone@example.com'])

    def test_an_owner_only_box_defaults_to_administrator_and_any_other_to_member(self):
        owner_only = {'administrators': ['owner@example.com'], 'users': [], 'support_email': 'support@example.org'}
        profiles = [{'id': 'owner-id', 'emails': ['owner@example.com'], 'role': None}]
        _, out = self.run_box([dict(p) for p in profiles], roster=owner_only, default='administrator')
        self.assertIn('PASS: 1 box roles set', out)
        with self.assertRaises(ValueError):
            self.run_box([dict(p) for p in profiles], roster=owner_only, default='member')
        with self.assertRaises(ValueError):
            self.run_box([dict(p) for p in self.BOX_PROFILES], default='administrator')

    def state_db(self, tmp, rows):
        db = Path(tmp) / 'openclaw.sqlite'
        con = sqlite3.connect(db)
        con.execute('CREATE TABLE user_profiles (id TEXT, role TEXT, merged_into TEXT)')
        con.execute('CREATE TABLE user_profile_emails (email TEXT, profile_id TEXT)')
        for profile_id, role, merged, emails in rows:
            con.execute('INSERT INTO user_profiles VALUES (?, ?, ?)', (profile_id, role, merged))
            con.executemany('INSERT INTO user_profile_emails VALUES (?, ?)', [(e, profile_id) for e in emails])
        con.commit(); con.close()
        return db

    def run_watch(self, rows, rounds=1):
        reconciled, waits = [], []
        with tempfile.TemporaryDirectory() as tmp:
            db = self.state_db(tmp, rows) if rows is not None else Path(tmp) / 'missing.sqlite'
            roster = Path(tmp) / 'roster.json'; roster.write_text(json.dumps(self.ROSTER))
            with contextlib.redirect_stderr(io.StringIO()):
                owner.watch(roster, db, lambda: reconciled.append(1), sleep=waits.append, rounds=rounds)
        return reconciled, waits

    def test_the_watch_reconciles_only_when_a_signed_in_person_lacks_their_role(self):
        settled = [('gateway-owner', None, None, []), ('owner-id', 'administrator', None, ['Owner@example.com']),
                   ('staff-id', 'member', None, ['staff@example.com']), ('old-id', None, 'owner-id', ['owner@example.com'])]
        self.assertEqual(self.run_watch(settled, rounds=3), ([], [2.0, 2.0, 2.0]))
        first_open = settled + [('later-id', None, None, ['later@example.com'])]
        self.assertEqual(self.run_watch(first_open), ([1], [2.0]))

    def test_the_watch_backs_off_when_it_cannot_read_the_state(self):
        self.assertEqual(self.run_watch(None, rounds=2), ([], [30.0, 30.0]))

    def test_missing_ambiguous_merged_shared_or_system_profiles_cannot_receive_staff_role(self):
        cases = [
            PROFILES[:2],
            PROFILES + [{'id': 'duplicate', 'emails': ['admin@example.org']}],
            [dict(p, mergedInto='elsewhere') if p['id'] == 'admin-id' else p for p in PROFILES],
            [{'id': 'shared', 'emails': IDENTITY['staff']['emails']}],
            [dict(p, id='gateway-owner') if p['id'] == 'admin-id' else p for p in PROFILES],
        ]
        for profiles in cases:
            with self.subTest(profiles=profiles), self.assertRaises(ValueError):
                owner.assignments(IDENTITY, profiles)


if __name__ == '__main__':
    unittest.main()
