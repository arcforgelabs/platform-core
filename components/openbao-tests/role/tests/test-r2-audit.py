#!/usr/bin/env python3
"""Audit upload proof with synthetic credentials and loopback HTTP only."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import threading
import unittest

from jinja2 import Environment, StrictUndefined
import yaml


ROLE = Path(__file__).resolve().parents[1]


class AuditCredentialsTest(unittest.TestCase):
    def test_audit_upload_uses_its_own_credentials_and_endpoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            backup = root / "etc/openbao/backup"
            backup.mkdir(parents=True)
            audit = root / "audit"
            audit.mkdir()
            closed = audit / "audit-20261029T010000Z.log.gz"
            closed.write_bytes(b"synthetic audit data")
            env = Environment(undefined=StrictUndefined)
            values = yaml.safe_load((ROLE / "defaults/main.yml").read_text())
            values.update(
                playbook_dir="/synthetic/ansible/playbooks", inventory_hostname="test-host",
                ansible_managed="synthetic test", openbao_audit_dir=str(audit),
            )
            for key, value in values.items():
                if isinstance(value, str):
                    values[key] = env.from_string(value).render(values)

            def lookup(plugin, command):
                args = shlex.split(command)
                identity = {
                    "r2-writer.sops.yaml": "snapshot", "audit-writer.sops.yaml": "audit",
                }[Path(args[-1]).name]
                field = {
                    '["r2_account_id"]': "account", '["r2_access_key_id"]': "id",
                    '["r2_secret_access_key"]': "secret",
                }[args[3]]
                return f"synthetic-{identity}-{field}"

            env.globals["lookup"] = lookup
            env.filters["quote"] = shlex.quote
            for task in yaml.safe_load((ROLE / "tasks/main.yml").read_text()):
                for module in ("ansible.builtin.copy", "ansible.builtin.template"):
                    config = task.get(module, {})
                    if not config.get("dest", "").startswith("/etc/openbao/backup/r2"):
                        continue
                    text = config.get("content")
                    if text is None:
                        text = (ROLE / "templates" / config["src"]).read_text()
                    (backup / Path(config["dest"]).name).write_text(env.from_string(text).render(values))

            curl = root / "curl"
            curl.write_text('''#!/usr/bin/env python3
import pathlib, sys
args = sys.argv[1:]
config = pathlib.Path(args[args.index("-K") + 1]).read_text()
assert 'user = "synthetic-audit-id:synthetic-audit-secret"' in config, "wrong audit credentials"
assert args[-1] == "https://synthetic-audit-account.r2.cloudflarestorage.com/example-logs/openbao-audit/test-host/2026/audit-20261029T010000Z.log.gz", "wrong audit endpoint or object"
assert pathlib.Path(args[args.index("-T") + 1]).read_bytes() == b"synthetic audit data"
''')
            curl.chmod(0o755)
            job = env.from_string((ROLE / "templates/openbao-audit-ship.sh.j2").read_text()).render(values)
            job = job.replace("/etc/openbao/backup/", str(backup) + "/")
            result = subprocess.run(["bash", "-c", job], env={**os.environ, "PATH": f"{root}:{os.environ['PATH']}"},
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(closed.exists(), "successful upload must remove the closed file")
            self.assertIn('user = "synthetic-snapshot-id:synthetic-snapshot-secret"',
                          (backup / "r2.curlrc").read_text())
            self.assertIn("https://synthetic-snapshot-account.r2.cloudflarestorage.com", (backup / "r2.env").read_text())

            requests = []

            class Upload(BaseHTTPRequestHandler):
                status = 403

                def do_PUT(self):
                    requests.append(self.rfile.read(int(self.headers["Content-Length"])))
                    self.send_response(self.status)
                    self.send_header("Content-Length", "0")
                    self.end_headers()

                def log_message(self, *args):
                    pass

            server = ThreadingHTTPServer(("127.0.0.1", 0), Upload)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                (backup / "r2-audit.env").write_text(
                    f"R2_ENDPOINT=http://127.0.0.1:{server.server_port}\n")
                closed.write_bytes(b"synthetic audit data")
                result = subprocess.run(["bash", "-c", job], env=os.environ,
                                        capture_output=True, text=True, timeout=10)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertEqual(closed.read_bytes(), b"synthetic audit data")
                Upload.status = 200
                result = subprocess.run(["bash", "-c", job], env=os.environ,
                                        capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertFalse(closed.exists())
                self.assertEqual(requests, [b"synthetic audit data"] * 2)
            finally:
                server.shutdown()
                server.server_close()
                thread.join()


if __name__ == "__main__":
    unittest.main()
