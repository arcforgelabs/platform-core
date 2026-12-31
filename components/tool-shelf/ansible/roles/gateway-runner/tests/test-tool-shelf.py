#!/usr/bin/env python3
"""The role puts the gateway tools on a shelf per commit (tasks/shelf.yml).

Runs the role's real shelf tasks with Ansible, locally, into a temporary
folder that stands for /opt/platform-tools, /usr/local/sbin and
/usr/local/libexec/platform-runner. Root only, because the tasks make the
files root-owned; it skips otherwise (PLATFORM_TEST_NO_SKIP=1, as in CI,
makes a skip fail). No network, no credentials.

    sudo python3 -I ansible/roles/gateway-runner/tests/test-tool-shelf.py
"""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import unittest

import yaml

ROLE = Path(__file__).resolve().parents[1]
REPO = ROLE.parents[2]
DEFAULTS = yaml.safe_load((ROLE / "defaults/main.yml").read_text())
DECLARED_SHELF = DEFAULTS["platform_shelf_tools"] + [
    dict(item, dir="sbin", mode="0755") for item in DEFAULTS["platform_mint_scripts"]]
SHELF = [item for item in DECLARED_SHELF if item["dest"] != "platform-keycloak-rehearsal"]
PLAIN = set(DEFAULTS["platform_shelf_plain"])
A, B = "a" * 40, "b" * 40
NO_SKIP = os.environ.get("PLATFORM_TEST_NO_SKIP") == "1"
SHELF_ID = re.compile(r"[0-9a-f]{40}")
PLAYBOOK = """- hosts: localhost
  connection: local
  gather_facts: false
  tasks:
    # As main.yml includes it, and run with --tags shelf as a tools-only role
    # run does: every shelf task must carry the tag.
    - ansible.builtin.include_role:
        name: gateway-runner
        tasks_from: shelf
        apply: {tags: [shelf]}
      tags: [shelf]
"""


def skip(reason):
    if NO_SKIP:
        raise AssertionError(f"would skip: {reason}")
    raise unittest.SkipTest(reason)


def sub(item):
    return "sbin" if item["dir"] == "sbin" else "libexec/platform-runner"


class Host:
    """A temporary host: a repo checkout per commit and the tool paths."""

    def __init__(self, root: Path):
        self.root = root
        self.tools = root / "opt/platform-tools"
        self.sbin = root / "usr/local/sbin"
        self.libexec = root / "usr/local/libexec/platform-runner"
        self.config = root / "etc/arcforge/platform"
        self.config.mkdir(parents=True)
        (root / "play.yml").write_text(PLAYBOOK)

    def checkout(self, name: str, mark: str) -> Path:
        """A checkout named like platform-role-self's, each tool marked."""
        repo = self.root / "role" / name
        for item in SHELF:
            dest = repo / item["src"]
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(f"{item['dest']} {mark}\n")
        return repo

    def run(self, repo: Path, more: dict | None = None, check: bool = False) -> str:
        ansible = shutil.which("ansible-playbook")
        if ansible is None:
            skip("ansible-playbook is required")
        extra = {"platform_repo_root": str(repo), "platform_tools_dir": str(self.tools),
                 "platform_sbin_dir": str(self.sbin), "platform_libexec_dir": str(self.libexec),
                 "platform_config_dir": str(self.config), **(more or {})}
        env = dict(os.environ, ANSIBLE_ROLES_PATH=str(REPO / "ansible/roles"),
                   ANSIBLE_NOCOLOR="1", ANSIBLE_RETRY_FILES_ENABLED="0")
        out = subprocess.run([ansible, str(self.root / "play.yml"), "-i", "localhost,", "-c", "local", "--tags", "shelf", "-e", json.dumps(extra)]
                             + (["--check", "--diff"] if check else []),
                             capture_output=True, text=True, env=env, cwd=self.root)
        if out.returncode:
            raise AssertionError(out.stdout + out.stderr)
        return out.stdout

    def fixed(self, item) -> Path:
        return (self.sbin if item["dir"] == "sbin" else self.libexec) / item["dest"]

    def current(self) -> str:
        """The id of the shelf current points at, checked."""
        target = Path(os.readlink(self.tools / "current"))
        assert target.parent == self.tools / "releases" and SHELF_ID.fullmatch(target.name), target
        return target.name

    def shelf(self, name: str, item) -> Path:
        return self.tools / "releases" / name / sub(item) / item["dest"]


class ToolShelf(unittest.TestCase):
    def setUp(self):
        if os.geteuid() != 0:
            skip("the shelf tasks make root-owned files")
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.host = Host(Path(self.tmp.name))

    def test_a_role_run_fills_its_shelf_and_links_each_fixed_path_through_current(self):
        host = self.host
        # A host from before shelves: every tool is a plain file at its fixed path.
        for item in SHELF:
            host.fixed(item).parent.mkdir(parents=True, exist_ok=True)
            host.fixed(item).write_text("before shelves\n")
        host.run(host.checkout(A, "A"))
        a = host.current()
        # The box user sync runs this role run's commit, also after a tools-only run.
        self.assertEqual((host.config / "box-users-sync.ref").read_text(), A + "\n")
        for item in SHELF:
            with self.subTest(tool=item["dest"]):
                on_shelf = host.shelf(a, item)
                self.assertEqual(on_shelf.read_text(), f"{item['dest']} A\n")
                info = on_shelf.stat()
                self.assertEqual((info.st_uid, oct(stat.S_IMODE(info.st_mode))), (0, oct(int(item["mode"], 8))))
                fixed = host.fixed(item)
                if item["dest"] in PLAIN:
                    self.assertFalse(fixed.is_symlink())
                    self.assertEqual(fixed.read_text(), f"{item['dest']} A\n")
                else:
                    self.assertEqual(os.readlink(fixed), str(host.tools / "current" / sub(item) / item["dest"]))
                    self.assertEqual(os.path.realpath(fixed), str(on_shelf))
        # platform-tofu refuses a tool in a folder that another user can write.
        shelf = host.tools / "releases" / a
        for folder in [host.tools / "releases", shelf, shelf / "sbin", shelf / "libexec",
                       shelf / "libexec/platform-runner", host.sbin, host.libexec]:
            with self.subTest(folder=str(folder)):
                info = folder.stat()
                self.assertEqual((info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)), (0, 0, 0o755))

    def test_a_later_run_moves_current_and_leaves_the_old_shelf_as_it_was(self):
        host = self.host
        host.run(host.checkout(A, "A"))
        a = host.current()
        tofu = next(item for item in SHELF if item["dest"] == "platform-tofu")
        started = os.path.realpath(host.fixed(tofu))  # a job that started on A
        host.run(host.checkout(B, "B"))
        b = host.current()
        self.assertNotEqual(a, b)
        self.assertEqual(Path(started).read_text(), "platform-tofu A\n")
        for item in SHELF:
            with self.subTest(tool=item["dest"]):
                self.assertEqual(host.shelf(a, item).read_text(), f"{item['dest']} A\n")
                self.assertEqual(host.fixed(item).read_text(), f"{item['dest']} B\n")

    def test_the_same_commit_again_changes_nothing(self):
        host = self.host
        repo = host.checkout(B, "B")
        host.run(repo)
        recap = host.run(repo)
        self.assertRegex(recap, r"changed=0\s")

    def test_a_check_of_the_installed_commit_changes_nothing(self):
        # platform-role-self check unpacks at check-<commit>, not <commit>.
        host = self.host
        host.run(host.checkout(A, "A"))
        recap = host.run(host.checkout("check-" + A, "A"), check=True)
        self.assertRegex(recap, r"changed=0\s")
        self.assertEqual((host.config / "box-users-sync.ref").read_text(), A + "\n")

    def test_a_new_commit_with_the_same_tools_reuses_their_shelf(self):
        # So the file watch reports a new shelf only when a tool changes.
        host = self.host
        host.run(host.checkout(A, "same"))
        a = host.current()
        def runtime_state():
            return {str(path): (path.read_bytes(), path.stat().st_ino,
                                stat.S_IMODE(path.stat().st_mode), path.stat().st_mtime_ns)
                    for item in SHELF
                    for path in (host.shelf(a, item), host.fixed(item))}
        before_runtime = runtime_state()
        receipt = host.tools / "releases" / a / "installed-tools.json"
        before_receipt = json.loads(receipt.read_text())
        self.assertEqual(before_receipt["source"], A)
        out = host.run(host.checkout(B, "same"))
        # The successful-install metadata and users pin advance, but all
        # executable bytes/inodes/modes/mtimes and the shelf selector stay put.
        changed = re.findall(r"TASK \[gateway-runner : ([^\]]+)\][^\n]*\nchanged:", out)
        self.assertEqual(changed, ["Record the exact installed tools for post-success source verification",
                                   "Pin the box user sync to this role run's commit"])
        self.assertEqual(runtime_state(), before_runtime)
        self.assertEqual(host.current(), a)
        after_receipt = json.loads(receipt.read_text())
        self.assertEqual(after_receipt["source"], B)
        self.assertEqual({k: v for k, v in before_receipt.items() if k != "source"},
                         {k: v for k, v in after_receipt.items() if k != "source"})
        self.assertEqual((receipt.stat().st_uid, stat.S_IMODE(receipt.stat().st_mode)), (0, 0o600))
        self.assertEqual((host.config / "box-users-sync.ref").read_text(), B + "\n")
        self.assertEqual([p.name for p in (host.tools / "releases").iterdir()], [a])

    def test_a_changed_mode_is_a_new_shelf(self):
        host = self.host
        host.run(host.checkout(A, "same"))
        a = host.current()
        extra = {"platform_shelf_tools": [dict(t, mode="0750") if t["dest"] == "platform-order-runner" else t
                                          for t in DEFAULTS["platform_shelf_tools"]]}
        host.run(host.checkout(B, "same"), extra)
        self.assertNotEqual(host.current(), a)


class ShelfIdentity(unittest.TestCase):
    """Run only the real naming tasks with local synthetic files and no root."""

    def setUp(self):
        if shutil.which("ansible-playbook") is None:
            skip("ansible-playbook is required")
        self.tmp = tempfile.TemporaryDirectory(prefix="shelf-bytes-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.source = self.root / "source"
        self.source.mkdir()
        self.asset = self.source / "tool"
        self.item = dict(src="tool", dir="libexec", dest="test-tool", mode="0755")
        self.result = self.root / "result.json"
        self.config = self.root / "ansible.cfg"
        self.config.write_text("[defaults]\nlocal_tmp = " + str(self.root / "controller-tmp")
                               + "\nremote_tmp = " + str(self.root / "remote-tmp") + "\n")
        self.play = self.root / "name.yml"
        self.play.write_text("""- hosts: localhost
  connection: local
  gather_facts: false
  tasks:
    - ansible.builtin.include_role:
        name: gateway-runner
        tasks_from: name-shelf
    - ansible.builtin.copy:
        content: '{{ {"shelf": platform_shelf, "tools": platform_shelf_all | map(attribute="dest") | list} | to_json }}'
        dest: '{{ result_file }}'
        mode: '0600'
""")

    def name_shelf(self, check=False, extra=None):
        self.result.unlink(missing_ok=True)
        values = dict(platform_repo_root=str(self.source),
                      platform_tools_dir=str(self.root / "tools"),
                      platform_shelf_tools=[self.item], platform_mint_scripts=[],
                      result_file=str(self.result))
        values.update(extra or {})
        env = dict(os.environ, ANSIBLE_CONFIG=str(self.config),
                   ANSIBLE_ROLES_PATH=str(REPO / "ansible/roles"),
                   ANSIBLE_NOCOLOR="1", ANSIBLE_RETRY_FILES_ENABLED="0",
                   ANSIBLE_LOCAL_TEMP=str(self.root / "controller-tmp"),
                   ANSIBLE_REMOTE_TEMP=str(self.root / "remote-tmp"),
                   ANSIBLE_REMOTE_TMP=str(self.root / "remote-tmp"),
                   ANSIBLE_HOME=str(self.root / "ansible-home"),
                   ANSIBLE_LOG_PATH=str(self.root / "ansible.log"))
        return subprocess.run([shutil.which("ansible-playbook"), str(self.play),
                               "-i", "localhost,", "-c", "local", "-e", json.dumps(values)]
                              + (["--check"] if check else []),
                              capture_output=True, text=True, env=env, cwd=self.root)

    def expected(self, data):
        content = "libexec/test-tool 0755 " + sha256(data).hexdigest() + ";"
        return str(self.root / "tools/releases" / sha256(content.encode()).hexdigest()[:40])

    def test_utf8_retains_exact_legacy_identity(self):
        data = "#!/bin/sh\nprintf 'hello café\n'\n\n".encode()
        self.asset.write_bytes(data)
        done = self.name_shelf()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(json.loads(self.result.read_text())["shelf"], self.expected(data))

    def test_the_rehearsal_runner_needs_its_own_opt_in(self):
        self.asset.write_text("#!/bin/sh\ntrue\n")
        rehearsal = "platform-keycloak-rehearsal"
        mint = [dict(src="tool", dest=rehearsal)]
        for enabled in (False, "false", True):
            with self.subTest(enabled=enabled):
                done = self.name_shelf(extra=dict(
                    platform_mint_scripts=mint, platform_keycloak_rehearsal_enabled=enabled))
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assertEqual(rehearsal in json.loads(self.result.read_text())["tools"], enabled is True)

    def test_binary_identity_uses_exact_bytes_and_changes_with_them(self):
        names = []
        for byte in (b"\xff", b"\xfe"):
            data = b"\x7fELF\x00" + byte + b"\r\n\x00"
            self.asset.write_bytes(data)
            done = self.name_shelf()
            self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
            name = json.loads(self.result.read_text())["shelf"]
            self.assertEqual(name, self.expected(data))
            names.append(name)
        self.assertNotEqual(*names)

    def test_all_byte_values_preserve_identity(self):
        data = bytes(range(256)) * 4
        self.asset.write_bytes(data)
        done = self.name_shelf()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(json.loads(self.result.read_text())["shelf"], self.expected(data))

    def test_check_mode_computes_the_same_identity(self):
        data = b"\x7fELF\x00\xff"
        self.asset.write_bytes(data)
        # The result copy is skipped in check mode; the naming assertion is real.
        with self.play.open("a") as stream:
            stream.write("    - ansible.builtin.assert:\n        that: platform_shelf == expected_shelf\n")
        self.play.write_text(self.play.read_text().replace(
            "that: platform_shelf == expected_shelf",
            "that: platform_shelf == '" + self.expected(data) + "'"))
        done = self.name_shelf(check=True)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertFalse(self.result.exists())


def load_tests(loader, tests, pattern):
    """Spread expensive host installs evenly while keeping local discovery complete."""
    part = os.environ.get("SHELF_PART")
    if part is None:
        return tests
    parts = ("tool-shelf-1", "tool-shelf-2", "tool-shelf-3")
    index = parts.index(part)
    shard = unittest.TestSuite()
    for suite in tests:
        shard.addTests(list(suite)[index::len(parts)])
    if not shard.countTestCases():
        raise ValueError("empty shelf partition")
    return shard


if __name__ == "__main__":
    unittest.main()
