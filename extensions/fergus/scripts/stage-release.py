#!/usr/bin/env python3
"""Emit a self-contained ClawHub/native OpenClaw package; never copy a whole repo."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
PAYLOAD = ('package.json', 'openclaw.plugin.json', 'README.md', 'LICENSE',
           'lib', 'skills', 'assets/icon.png')
RECEIPT = 'lib/build-receipt.json'
BUILD_INPUTS = ('package.json', 'package-lock.json', 'openclaw.plugin.json',
                'tsconfig.json', 'src', 'scripts/stage-release.py', 'assets/icon.png')

def _hashes(root, paths, exclude=()):
    files = []
    for relative in paths:
        path = root / relative
        candidates = [path, *path.rglob('*')] if path.is_dir() else [path]
        if any(p.is_symlink() for p in candidates):
            raise ValueError('Symlink in build inputs or output; path withheld')
        files.extend(p for p in candidates if p.is_file()
                     and p.relative_to(root).as_posix() not in exclude)
        if not path.exists():
            raise ValueError('Missing build input or output; path withheld')
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(files)}

def _exact_version(value):
    # Deliberately only canonical release versions, not npm ranges/tags. This
    # is a provenance field, never a compatibility-range parser.
    if not isinstance(value, str) or not re.fullmatch(
            r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', value):
        raise ValueError('Provenance requires exact release versions, not ranges or tags')
    return value

def _metadata():
    package = json.loads((ROOT / 'package.json').read_text())
    manifest = json.loads((ROOT / 'openclaw.plugin.json').read_text())
    version = _exact_version(package.get('version'))
    if version != _exact_version(manifest.get('version')):
        raise ValueError('Package and manifest versions must match')
    build = package.get('openclaw', {}).get('build', {})
    versions = {key: _exact_version(build.get(key))
                for key in ('openclawVersion', 'pluginSdkVersion')}
    pin = _exact_version(package.get('devDependencies', {}).get('openclaw'))
    lock = json.loads((ROOT / 'package-lock.json').read_text())
    if (set(versions.values()) != {pin}
            or lock['packages']['']['devDependencies'].get('openclaw') != pin
            or lock['packages']['node_modules/openclaw'].get('version') != pin):
        raise ValueError('Build provenance and locked development host must match exactly')
    return version, versions

def _commit():
    return subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()

def build():
    """Secretless build owner; the existing workflow carries lib/ as data."""
    if 'PLATFORM_DENY_KEY' in os.environ:
        raise ValueError('Never build with the deny-list key in the environment')
    version, versions = _metadata()
    host = ROOT / 'node_modules/openclaw'
    metadata = host / 'package.json'
    installed = json.loads(metadata.read_text())
    if (installed.get('name') != 'openclaw'
            or _exact_version(installed.get('version')) != versions['openclawVersion']):
        raise ValueError('Installed OpenClaw/SDK differs from exact build provenance')
    # Read the installed package's export metadata as data; never import the
    # host/plugin in the key-bearing stage. Host and SDK ship in one package.
    entry = installed['exports']['./plugin-sdk/plugin-entry']['types']
    sdk_entry = (host / entry).resolve()
    if not sdk_entry.is_relative_to(host.resolve()) or not sdk_entry.is_file():
        raise ValueError('Installed SDK types export is missing or outside its package')
    sdk = {'version': installed['version'],
           'packageSha256': hashlib.sha256(metadata.read_bytes()).hexdigest(),
           'entryTypesSha256': hashlib.sha256(sdk_entry.read_bytes()).hexdigest()}
    source = _hashes(ROOT, BUILD_INPUTS)
    commit = _commit()
    # Remove stale output/receipts so failed or partial compilation cannot be
    # combined with a previous successful build. Never follow output symlinks.
    lib = ROOT / 'lib'
    if lib.is_symlink():
        raise ValueError('Symlink build output forbidden')
    if lib.exists():
        shutil.rmtree(lib)
    subprocess.run(['node', str(ROOT / 'node_modules/typescript/bin/tsc'),
                    '-p', 'tsconfig.json'], cwd=ROOT, check=True)
    if (source != _hashes(ROOT, BUILD_INPUTS) or commit != _commit()
            or sdk['packageSha256'] != hashlib.sha256(metadata.read_bytes()).hexdigest()
            or sdk['entryTypesSha256'] != hashlib.sha256(sdk_entry.read_bytes()).hexdigest()):
        raise ValueError('Build source or SDK changed during compilation')
    receipt = {'schemaVersion': 1, 'sourceCommit': commit,
               'packageVersion': version, 'build': versions, 'sdk': sdk,
               'sourceFiles': source, 'files': _hashes(ROOT, ('lib',))}
    (ROOT / RECEIPT).write_text(json.dumps(receipt, indent=2) + '\n')

def _build_proof():
    version, versions = _metadata()
    try:
        receipt = json.loads((ROOT / RECEIPT).read_text())
        sdk = receipt['sdk']
        if (receipt['schemaVersion'] != 1
                or receipt['sourceCommit'] != _commit()
                or receipt['packageVersion'] != version
                or receipt['build'] != versions
                or sdk['version'] != versions['pluginSdkVersion']
                or any(not re.fullmatch(r'[0-9a-f]{64}', sdk[key])
                       for key in ('packageSha256', 'entryTypesSha256'))
                or receipt['sourceFiles'] != _hashes(ROOT, BUILD_INPUTS)
                or receipt['files'] != _hashes(ROOT, ('lib',), exclude=(RECEIPT,))
                or not receipt['files']):
            raise ValueError()
    except (OSError, ValueError, KeyError, TypeError):
        raise ValueError('Missing, stale or inconsistent secretless build receipt; rebuild') from None
    return receipt

def stage(output):
    if output.exists():
        raise ValueError('Output must be new; never overwrite a checkout or private profile')
    dirty = subprocess.check_output(
        ['git', 'status', '--porcelain', '--untracked-files=all', '--', '.'],
        cwd=ROOT, text=True).strip()
    if dirty:
        raise ValueError('Commit package source and generated build changes before staging')
    receipt = _build_proof()
    payload = _hashes(ROOT, PAYLOAD)
    output.mkdir(parents=True)
    for relative in PAYLOAD:
        source = ROOT / relative
        # Check before copying: copytree otherwise dereferences source symlinks.
        candidates = [source, *source.rglob('*')] if source.is_dir() else [source]
        if any(p.is_symlink() for p in candidates):
            raise ValueError(f'Symlink source forbidden: {relative}')
        dest = output / relative
        dest.parent.mkdir(parents=True, exist_ok=True)
        if source.is_dir(): shutil.copytree(source, dest)
        else: shutil.copy2(source, dest)
    if (payload != _hashes(output, PAYLOAD)
            or receipt['sourceFiles'] != _hashes(ROOT, BUILD_INPUTS)
            or receipt['files'] != _hashes(output, ('lib',), exclude=(RECEIPT,))
            or receipt != json.loads((output / RECEIPT).read_text())):
        raise ValueError('Payload changed while copying; refusing provenance')
    (output / 'lib/cli.js').chmod(0o755)
    package = json.loads((output / 'package.json').read_text())
    # The assembler itself is source-repo tooling, not a runtime dependency.
    package['files'] = ['lib', 'skills', 'openclaw.plugin.json',
                        'README.md', 'LICENSE', 'assets/icon.png', 'PROVENANCE.json']
    (output / 'package.json').write_text(json.dumps(package, indent=2) + '\n')
    provenance = {
        'sourceCommit': receipt['sourceCommit'],
        'sourcePath': 'extensions/fergus',
        'buildReceipt': receipt,
        'files': {str(p.relative_to(output)): hashlib.sha256(p.read_bytes()).hexdigest()
                  for p in sorted(output.rglob('*')) if p.is_file()},
    }
    # Bind the final receipt to this checkout after copying and scanning too.
    if (receipt['sourceCommit'] != _commit() or subprocess.check_output(
            ['git', 'status', '--porcelain', '--untracked-files=all', '--', '.'],
            cwd=ROOT, text=True).strip()):
        raise ValueError('Source identity or clean-tree state changed; refusing provenance')
    (output / 'PROVENANCE.json').write_text(json.dumps(provenance, indent=2) + '\n')
    print(output)

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--output', type=Path)
    action.add_argument('--build', action='store_true',
                        help='Compile without secrets and record installed SDK/source/output proof')
    args = parser.parse_args(argv)
    if args.build:
        build()
    else:
        stage(args.output.resolve())


if __name__ == '__main__':
    main()
