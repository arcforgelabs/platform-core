#!/usr/bin/env python3
"""Real package lifecycle in hosted role-test's disposable Ubuntu container.

No mock modules or changed production tasks. The newer-version control changes
only Debian version metadata; it is not a later vendor release binary.
"""
from pathlib import Path
import hashlib
import os
import re
import stat
import shutil
import subprocess
import time

import yaml

REPO = Path('/repo')
WORK = Path('/tmp/cloudflared-package-proof')
POLICY = Path('/usr/sbin/policy-rc.d')
ENV = {
    'PATH': '/tmp/package-venv/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    'HOME': '/tmp/package-home', 'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8',
    'ANSIBLE_CONFIG': str(WORK / 'ansible.cfg'), 'ANSIBLE_NOCOLOR': '1',
    'ANSIBLE_LOCALHOST_WARNING': 'false', 'PYTHONDONTWRITEBYTECODE': '1',
}


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def run(args, *, stdin=None):
    result = subprocess.run(args, input=stdin, text=True, env=ENV,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            timeout=120)
    print('$', ' '.join(map(str, args)), '\n' + result.stdout, flush=True)
    return result


def checked(args, **kwargs):
    result = run(args, **kwargs)
    assert result.returncode == 0, (args, result.returncode)
    return result.stdout


def policy_state():
    if not POLICY.exists():
        return None
    info = POLICY.stat()
    return digest(POLICY), stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid


def inactive():
    for directory in ['/etc/systemd/system', '/usr/lib/systemd/system',
                      '/lib/systemd/system', '/etc/init.d', '/run']:
        assert not [p for p in Path(directory).rglob('*') if 'cloudflared' in p.name]
    for comm in Path('/proc').glob('[0-9]*/comm'):
        try:
            assert comm.read_text().strip() != 'cloudflared', str(comm)
        except (FileNotFoundError, ProcessLookupError):
            pass
    assert not Path('/etc/cloudflared').exists()


def installed(version, held):
    query = checked(['dpkg-query', '-W', '-f=${Version} ${db:Status-Status}', 'cloudflared'])
    assert query == version + ' installed', query
    selection = checked(['dpkg', '--get-selections', 'cloudflared']).split()
    assert selection == ['cloudflared', 'hold' if held else 'install'], selection
    info = Path('/usr/bin/cloudflared').stat()
    assert (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (0, 0, 0o755)
    assert Path('/usr/local/bin/cloudflared').resolve() == Path('/usr/bin/cloudflared')
    assert Path('/usr/local/etc/cloudflared/.installedFromPackageManager').is_file()
    inactive()


def apply(label, *, repeat=False, refuse=False):
    policy_before = policy_state()
    result = run(['ansible-playbook', '-i', 'localhost,', str(WORK / 'play.yml'), '--diff'])
    (WORK / (label + '.log')).write_text(result.stdout)
    assert policy_state() == policy_before, 'policy-rc.d was not preserved/restored'
    if refuse:
        assert result.returncode != 0
        assert 'later version' in result.stdout.lower(), result.stdout
    else:
        assert result.returncode == 0
        if repeat:
            assert re.search(r'changed=0\s+unreachable=0\s+failed=0', result.stdout)
    inactive()


def package_state():
    paths = [Path('/var/lib/dpkg/status'), Path('/usr/bin/cloudflared'),
             *Path('/var/lib/dpkg/info').glob('cloudflared.*')]
    return ({str(p): (digest(p), stat.S_IMODE(p.stat().st_mode),
                      p.stat().st_uid, p.stat().st_gid) for p in paths if p.is_file()},
            os.readlink('/usr/local/bin/cloudflared'), policy_state())


def main():
    assert Path('/.dockerenv').is_file() and os.geteuid() == 0
    assert any(line.split()[4] == '/repo' and 'ro' in line.split()[5].split(',')
               for line in Path('/proc/self/mountinfo').read_text().splitlines())
    assert not Path('/usr/bin/cloudflared').exists()
    WORK.mkdir()
    Path(ENV['HOME']).mkdir()
    (WORK / 'ansible.cfg').write_text('[defaults]\nretry_files_enabled = False\n')
    owner = REPO / 'ansible/roles/gateway-runner/tasks/cloudflared.yml'
    (WORK / 'play.yml').write_text(yaml.safe_dump([{
        'hosts': 'localhost', 'connection': 'local', 'gather_facts': False,
        'vars': {'ansible_python_interpreter': '/usr/bin/python3',
                 'platform_versions': "{{ lookup('ansible.builtin.file', '/repo/versions.yaml') | from_yaml }}"},
        'tasks': [{'ansible.builtin.import_tasks': str(owner)}],
    }]))
    package = yaml.safe_load((REPO / 'versions.yaml').read_text())['packages']['cloudflared']
    version = package['version']
    assert version == '2026.8.2'
    cache = Path('/var/cache/apt/archives') / ('cloudflared-' + version + '-amd64.deb')
    # Ubuntu's image may supply a Docker policy; retain it outside the case.
    original_policy = policy_state()
    if original_policy is not None:
        POLICY.rename(WORK / 'image-policy-rc.d')
    try:
        apply('fresh-absent-policy')  # unchanged get_url fetches/verifies vendor deb
        assert digest(cache) == package['sha256']
        installed(version, True)
        assert 'cloudflared version ' + version + ' ' in checked(['/usr/bin/cloudflared', '--version'])
        apply('repeat-absent-policy', repeat=True)
        installed(version, True)

        checked(['dpkg', '--set-selections'], stdin='cloudflared install\n')
        # apt may clean its archive cache after a real package operation.
        retained = WORK / 'vendor.deb'
        shutil.copyfile(cache, retained)
        checked(['dpkg', '--purge', 'cloudflared'])  # execute actual vendor postrm
        assert not Path('/usr/bin/cloudflared').exists()
        assert not Path('/usr/local/bin/cloudflared').exists()
        POLICY.write_text('#!/bin/sh\n# preexisting policy sentinel\nexit 42\n')
        POLICY.chmod(0o750)
        sentinel = policy_state()
        apply('fresh-existing-policy')
        installed(version, True)
        apply('repeat-existing-policy', repeat=True)
        installed(version, True)
        assert policy_state() == sentinel

        newer = WORK / 'newer'
        checked(['dpkg-deb', '--raw-extract', str(retained), str(newer)])
        control = newer / 'DEBIAN/control'
        metadata = control.read_text()
        newer_version = version + '+fixture1'
        assert 'Version: ' + version + '\n' in metadata
        control.write_text(metadata.replace('Version: ' + version + '\n',
                                            'Version: ' + newer_version + '\n'))
        assert digest(newer / 'usr/bin/cloudflared') == digest('/usr/bin/cloudflared')
        for script in ['postinst', 'postrm']:
            assert digest(newer / 'DEBIAN' / script) == digest('/var/lib/dpkg/info/cloudflared.' + script)
        newer_deb = WORK / 'newer.deb'
        checked(['dpkg-deb', '--build', '--root-owner-group', str(newer), str(newer_deb)])
        checked(['dpkg', '--set-selections'], stdin='cloudflared install\n')
        checked(['dpkg', '--install', str(newer_deb)])
        installed(newer_version, False)
        before = package_state()
        apply('reject-newer', refuse=True)
        assert package_state() == before, 'newer installed package changed on refusal'
        installed(newer_version, False)
        assert policy_state() == sentinel
        print('PASS: actual fresh/repeat/policy restoration/nonactivation/newer refusal; '
              'newer control uses synthetic metadata, not a later vendor release', flush=True)
    finally:
        if POLICY.exists():
            POLICY.unlink()
        if original_policy is not None:
            (WORK / 'image-policy-rc.d').rename(POLICY)
        assert policy_state() == original_policy


if __name__ == '__main__':
    started = time.monotonic()
    try:
        main()
    finally:
        print('Package lifecycle wall seconds:', round(time.monotonic() - started, 3), flush=True)
