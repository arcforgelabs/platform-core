#!/usr/bin/env python3
"""Stage this built plugin through Platform's shared leak checks; no plugin imports."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location('platform_plugin_stage', ROOT.parent / 'fergus/scripts/stage-release.py')
shared = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(shared)
shared.ROOT = ROOT
RECEIPT = 'dist/build-receipt.json'
INPUTS = ('package.json', 'package-lock.json', 'openclaw.plugin.json', 'src',
          'scripts/build.mjs', 'scripts/stage-release.py', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'assets/icon.png')
PAYLOAD = ('package.json', 'openclaw.plugin.json', 'dist', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'assets/icon.png')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sources():
    return shared._hashes(ROOT, INPUTS, exclude=('src/runtime.generated.ts',))


def metadata():
    package = json.loads((ROOT / 'package.json').read_text())
    manifest = json.loads((ROOT / 'openclaw.plugin.json').read_text())
    require(package['name'] == '@arcforgelabs/openclaw-artifact-review', 'Wrong package')
    require(manifest['id'] == 'arcforgelabs-artifact-review', 'Wrong plugin')
    require(package['version'] == manifest['version'], 'Version mismatch')
    versions = package['openclaw']['build']
    pin = package['devDependencies']['openclaw']
    require(re.fullmatch(r'[0-9]+[.][0-9]+[.][0-9]+(?:-[0-9A-Za-z.-]+)?', pin), 'Exact host version required')
    require(versions == {'openclawVersion': pin, 'pluginSdkVersion': pin}, 'SDK provenance mismatch')
    lock = json.loads((ROOT / 'package-lock.json').read_text())
    require(lock['packages']['']['devDependencies']['openclaw'] == pin, 'Root lock differs')
    require(lock['packages']['node_modules/openclaw']['version'] == pin, 'SDK lock differs')
    require(set(manifest['toolMetadata']) == set(manifest['contracts']['tools']), 'Tool metadata incomplete')
    return package, versions


def record_build():
    require('PLATFORM_DENY_KEY' not in os.environ, 'Build must never receive a release secret')
    package, versions = metadata()
    host = ROOT / 'node_modules/openclaw'
    sdk_package = host / 'package.json'
    installed = json.loads(sdk_package.read_text())
    require(installed['version'] == versions['openclawVersion'], 'Installed host differs')
    entry = (host / installed['exports']['./plugin-sdk/plugin-entry']['types']).resolve()
    require(entry.is_relative_to(host.resolve()) and entry.is_file(), 'Invalid SDK type export')
    receipt = {'schemaVersion': 1, 'sourceCommit': shared._commit(), 'packageVersion': package['version'],
               'build': versions, 'sdk': {'packageSha256': hashlib.sha256(sdk_package.read_bytes()).hexdigest(),
                                         'entryTypesSha256': hashlib.sha256(entry.read_bytes()).hexdigest()},
               'sourceFiles': sources(), 'files': shared._hashes(ROOT, ('dist',), exclude=(RECEIPT,))}
    (ROOT / RECEIPT).write_text(json.dumps(receipt, indent=2) + '\n')


def stage(output):
    require(not output.exists(), 'Output must be new; no overwrite')
    dirty = lambda: subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=all', '--', '.'], cwd=ROOT, text=True).strip()
    require(not dirty(), 'Commit source before staging')
    package, versions = metadata()
    receipt = json.loads((ROOT / RECEIPT).read_text())
    require(receipt['schemaVersion'] == 1 and receipt['sourceCommit'] == shared._commit(), 'Wrong source build')
    require(receipt['packageVersion'] == package['version'] and receipt['build'] == versions, 'Wrong build metadata')
    require(receipt['sourceFiles'] == sources(), 'Source changed since build')
    require(receipt['files'] == shared._hashes(ROOT, ('dist',), exclude=(RECEIPT,)), 'Output changed since build')
    require(receipt['files'], 'Empty build')
    expected = shared._hashes(ROOT, PAYLOAD)
    output.mkdir(parents=True)
    for relative in PAYLOAD:
        source, target = ROOT / relative, output / relative
        # _hashes already refused every source symlink, including directories.
        target.parent.mkdir(parents=True, exist_ok=True)
        if source.is_dir(): shutil.copytree(source, target)
        else: shutil.copy2(source, target)
    require(expected == shared._hashes(output, PAYLOAD), 'Copied bytes differ')
    for key in ('devDependencies', 'scripts'): package.pop(key, None)
    package['files'] = ['dist', 'openclaw.plugin.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'assets/icon.png', 'PROVENANCE.json']
    (output / 'package.json').write_text(json.dumps(package, indent=2) + '\n')
    provenance = {'sourceCommit': receipt['sourceCommit'], 'sourcePath': 'extensions/artifact-review',
                  'buildReceipt': receipt, 'files': {str(p.relative_to(output)): hashlib.sha256(p.read_bytes()).hexdigest()
                                                    for p in sorted(output.rglob('*')) if p.is_file()}}
    (output / 'PROVENANCE.json').write_text(json.dumps(provenance, indent=2) + '\n')
    shared.validate(output)
    require(receipt['sourceCommit'] == shared._commit() and receipt['sourceFiles'] == sources() and not dirty(), 'Source changed during stage')
    print(output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--record-build', action='store_true')
    action.add_argument('--output', type=Path)
    args = parser.parse_args()
    if args.record_build: record_build()
    else:
        shared.qualify_key()
        stage(args.output.resolve())
