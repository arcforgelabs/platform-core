#!/usr/bin/env python3
"""Reconcile internal staff roles through stock Gateway RPC, as its OS user.

Private loopback owner password stays in memory/environment, never argv/output.
Input is the reviewed internal identity, NOT a public request. Authentication
must already have materialized each verified email's durable profile. Missing
or ambiguous profiles fail closed; no profile creation/linking/merging occurs.
"""
import argparse
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time


def assignments(identity, profiles):
    emails = identity['staff']['emails']
    support = identity['support_email']
    if not emails or len(set(emails)) != len(emails) or support not in emails:
        raise ValueError('invalid reviewed staff list')
    selected = {}
    for email in emails:
        found = [p for p in profiles if email in p.get('emails', []) and not p.get('mergedInto')]
        if len(found) != 1 or found[0]['id'] == 'gateway-owner':
            raise ValueError('staff sign-in must first establish one non-owner verified profile')
        profile_id = found[0]['id']
        role = 'administrator' if email == support or email in identity.get('administrators', []) else 'member'
        if profile_id in selected:
            raise ValueError('distinct staff emails must resolve to distinct profiles')
        selected[profile_id] = role
    return {p['id']: selected.get(p['id'], 'unassigned') for p in profiles
            if p['id'] != 'gateway-owner' and not p.get('mergedInto')}


def box_assignments(roster, profiles):
    """An Arc Forge sign-in box: the roles of the people who have signed in.

    roster is the box's lists from the Platform console (Keycloak's
    /boxes/<box>/administer and /operate groups), written by the role. A
    person on the administer list (or the support address) gets
    administrator, on the operate list member, and a profile on neither list
    observer, the lowest role this box defines (its access is already refused
    by allowUsers). A listed person who has not signed in yet has no profile
    and is skipped: the timer gives the role after the first sign-in.
    """
    administrators = {e.lower() for e in roster['administrators']} | {roster['support_email'].lower()}
    users = {e.lower() for e in roster['users']}
    wanted = {}
    for profile in profiles:
        if profile['id'] == 'gateway-owner' or profile.get('mergedInto'):
            continue
        emails = {e.lower() for e in profile.get('emails', [])}
        wanted[profile['id']] = ('administrator' if emails & administrators
                                 else 'member' if emails & users else 'observer')
    return wanted


PROFILE_QUERY = ('SELECT p.id, p.role, e.email FROM user_profiles p '
                 'LEFT JOIN user_profile_emails e ON e.profile_id = p.id '
                 'WHERE p.merged_into IS NULL')


def read_profiles(db):
    """The profiles as users.list shapes them (id, role, emails), read only."""
    con = sqlite3.connect(f'file:{db}?mode=ro', uri=True, timeout=1)
    try:
        rows = con.execute(PROFILE_QUERY).fetchall()
    finally:
        con.close()
    profiles = {}
    for profile_id, role, email in rows:
        profile = profiles.setdefault(profile_id, {'id': profile_id, 'role': role, 'emails': []})
        if email:
            profile['emails'].append(email)
    return list(profiles.values())


def roles_due(roster, profiles):
    """True when a signed-in person's stored role is not their console role."""
    wanted = box_assignments(roster, profiles)
    return any(p.get('role') != wanted[p['id']] for p in profiles if p['id'] in wanted)


def watch(roster_path, db, reconcile, interval=2.0, backoff=30.0, sleep=time.sleep, rounds=None):
    """Set a person's console role a few seconds after their first open of the
    box, not up to a minute later: a cheap read every interval, and the stock
    reconcile only when a role is due. A failure waits backoff seconds."""
    while rounds is None or rounds > 0:
        if rounds is not None:
            rounds -= 1
        wait = interval
        try:
            if roles_due(json.loads(Path(roster_path).read_text()), read_profiles(db)):
                reconcile()
        except (KeyError, ValueError, OSError, sqlite3.Error, subprocess.TimeoutExpired) as error:
            print('Box role watch: ' + type(error).__name__ + ': ' + str(error), file=sys.stderr, flush=True)
            wait = backoff
        sleep(wait)


def main(argv=()):
    parser = argparse.ArgumentParser()
    parser.add_argument('--cli-json', type=json.loads,
                        default=['bash', '-lc', 'exec openclaw "$@"', 'openclaw'])
    parser.add_argument('--box-roster', type=Path)
    parser.add_argument('--watch', action='store_true')
    args = parser.parse_args(argv)
    if args.watch:
        if not args.box_roster:
            raise ValueError('--watch needs --box-roster')
        db = Path.home() / '.openclaw/state/openclaw.sqlite'
        watch(args.box_roster, db, lambda: main(['--box-roster', str(args.box_roster)]))
        return
    cli = args.cli_json
    home = Path.home()
    config = json.loads((home / '.openclaw/openclaw.json').read_text())
    if args.box_roster:
        identity = json.loads(args.box_roster.read_text())
        listed = sorted({e.lower() for e in identity['users'] + identity['administrators']})
        admins = {e.lower() for e in identity['administrators']}
        default = 'administrator' if admins and set(listed) <= admins else 'member'
        if (config['gateway']['mode'] != 'local' or config['gateway']['bind'] != 'loopback' or
                config['gateway']['roles']['default'] != default):
            raise ValueError('the box role settings are not installed')
        if sorted(config['gateway']['auth']['trustedProxy']['allowUsers']) != (listed or ['no-box-user@closed.invalid']):
            raise ValueError('origin admission and the box roster disagree')
    else:
        identity = json.load(sys.stdin)
        if (config['gateway']['mode'] != 'local' or config['gateway']['bind'] != 'loopback' or
                config['gateway']['roles']['default'] != 'unassigned'):
            raise ValueError('internal zero-privilege default is not installed')
        if set(config['gateway']['auth']['trustedProxy']['allowUsers']) != set(identity['staff']['emails']):
            raise ValueError('origin admission and reviewed staff roster disagree')
    password = json.loads((home / '.arcforge/secrets.json').read_text())['gateway']['password']
    port = config['gateway'].get('port', 18789)
    if not isinstance(port, int) or not 1024 <= port <= 65535:
        raise ValueError('invalid local Gateway port')
    env = dict(os.environ, OPENCLAW_GATEWAY_PASSWORD=password, OPENCLAW_GATEWAY_PORT=str(port),
               OPENCLAW_STATE_DIR=str(home / '.openclaw'), OPENCLAW_CONFIG_PATH=str(home / '.openclaw/openclaw.json'))
    for key in ('OPENCLAW_GATEWAY_TOKEN', 'OPENCLAW_GATEWAY_URL', 'OPENCLAW_AGENT_DIR'):
        env.pop(key, None)

    def rpc(method, params=None):
        command = cli + ['gateway', 'call', method,
                   '--expect-url', f'ws://127.0.0.1:{port}', '--json']
        if params is not None:
            command += ['--params', json.dumps(params)]
        result = subprocess.run(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        if result.returncode != 0:
            raise ValueError('private Gateway RPC failed; no credential or response body logged')
        return json.loads(result.stdout)

    profiles = rpc('users.list')['profiles']
    wanted = box_assignments(identity, profiles) if args.box_roster else assignments(identity, profiles)
    lowest = 'observer' if args.box_roster else 'unassigned'
    changed = 0
    for profile in sorted(profiles, key=lambda p: wanted.get(p['id']) != lowest):
        profile_id = profile['id']
        if profile_id in wanted and profile.get('role') != wanted[profile_id]:
            result = rpc('users.setRole', {'profileId': profile_id, 'role': wanted[profile_id]})
            if result['profile']['id'] != profile_id or result['profile'].get('role') != wanted[profile_id]:
                raise ValueError('Gateway did not acknowledge the requested durable role')
            changed += 1
    if not changed and args.box_roster:
        return
    current = {p['id']: p for p in rpc('users.list')['profiles']}
    if any(current.get(profile_id, {}).get('role') != role for profile_id, role in wanted.items()):
        raise ValueError('durable staff role readback disagrees')
    print(f'PASS: {changed} box roles set from the console lists' if args.box_roster else
          'PASS: reviewed staff roles reconciled by private stock RPC; stale roles revoked')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (KeyError, ValueError, OSError, subprocess.TimeoutExpired) as error:
        print('Staff role provisioning refused: ' + str(error), file=sys.stderr)
        sys.exit(1)
