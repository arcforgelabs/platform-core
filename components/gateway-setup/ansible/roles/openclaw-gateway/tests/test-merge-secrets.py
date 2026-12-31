#!/usr/bin/env python3
"""Filesystem contract: independent recovery survives target loss; no silent rotation."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "files/merge-secrets.py"
PROVIDER = {"tunnel_token": "synthetic-tunnel", "r2_access_key_id": "synthetic-id",
            "r2_secret_access_key": "synthetic-writer"}


class MergeSecretsTests(unittest.TestCase):
    def merge(self, home, given):
        result = subprocess.run([sys.executable, "-I", str(SCRIPT)], input=json.dumps(given),
                                env={"HOME": str(home), "PATH": os.defpath}, capture_output=True, text=True)
        for value in given.values():
            if isinstance(value, str) and value.strip():
                self.assertNotIn(value, result.stdout + result.stderr)
        return result

    def test_independent_custody_survives_target_loss_and_refuses_mismatch_without_writes(self):
        given = {**PROVIDER, "backup_passphrase": "synthetic-independent-recovery"}
        for _ in range(2):  # two empty target filesystems, same separately held custody
            with tempfile.TemporaryDirectory() as home:
                path = Path(home) / ".arcforge/secrets.json"
                result = self.merge(home, given)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(path.read_text())["storage"]["offsite"]["passphrase"],
                                 "synthetic-independent-recovery")
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                before = path.read_bytes()
                self.assertFalse(json.loads(self.merge(home, given).stdout)["changed"])
                result = self.merge(home, {**given, "backup_passphrase": "synthetic-conflicting-recovery"})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(path.read_bytes(), before)
                self.assertEqual(list(path.parent.glob(".secrets.*")), [])

    def test_refuses_without_custody_and_keeps_unrelated_secrets(self):
        with tempfile.TemporaryDirectory() as home:
            self.assertNotEqual(self.merge(home, PROVIDER).returncode, 0)
            self.assertFalse((Path(home) / ".arcforge/secrets.json").exists())
            given = {**PROVIDER, "backup_passphrase": "synthetic-custody"}
            self.assertEqual(self.merge(home, given).returncode, 0)
            path = Path(home) / ".arcforge/secrets.json"
            data = json.loads(path.read_text())
            data["memory"] = {"openaiKey": "synthetic-person-added"}
            path.write_text(json.dumps(data))
            self.assertEqual(self.merge(home, {**given, "r2_secret_access_key": "synthetic-new-writer"}).returncode, 0)
            self.assertEqual(json.loads(path.read_text())["memory"], data["memory"])

    def test_custody_replaces_a_host_made_passphrase_only_with_a_new_folder(self):
        def host(home, prefix):
            root = Path(home) / ".openclaw"
            root.mkdir(exist_ok=True)
            (root / "secrets.json").write_text(json.dumps({"storage": {"offsite": {"passphrase": "synthetic-host-made"}}}))
            if prefix:
                (root / "openclaw.json").write_text(json.dumps(
                    {"storage": {"locations": {"offsite": {"settings": {"prefix": prefix}}}}}))
            return root / "secrets.json"

        given = {**PROVIDER, "backup_passphrase": "synthetic-custody"}
        for prefix, target in (("openclaw-2", "openclaw-2"), (None, "openclaw-3"), ("openclaw-2", None)):
            with tempfile.TemporaryDirectory() as home:
                path = host(home, prefix)
                before = path.read_bytes()
                result = self.merge(home, {**given, **({"backup_prefix": target} if target else {})})
                self.assertNotEqual(result.returncode, 0)  # same folder, or folder unknown: refuse
                self.assertIn("refusing rotation", result.stderr)
                self.assertEqual(path.read_bytes(), before)
                self.assertFalse((Path(home) / ".arcforge/secrets.json").exists())

        with tempfile.TemporaryDirectory() as home:
            host(home, "openclaw-2")
            path = Path(home) / ".arcforge/secrets.json"
            moving = {**given, "backup_prefix": "openclaw-3"}
            for _ in range(2):
                result = self.merge(home, moving)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(path.read_text())["storage"]["offsite"]["passphrase"], "synthetic-custody")
            (Path(home) / ".openclaw/openclaw.json").write_text(json.dumps(
                {"storage": {"locations": {"offsite": {"settings": {"prefix": "openclaw-3"}}}}}))
            self.assertNotEqual(self.merge(home, {**moving, "backup_passphrase": "synthetic-other"}).returncode, 0)

    def test_old_file_moves_out_of_the_state_folder_with_every_value(self):
        given = {**PROVIDER, "backup_passphrase": "synthetic-custody"}
        with tempfile.TemporaryDirectory() as home:
            old = Path(home) / ".openclaw/secrets.json"
            old.parent.mkdir()
            old.write_text(json.dumps({"gateway": {"password": "synthetic-made-once"},
                                       "memory": {"openaiKey": "synthetic-person-added"}}))
            result = self.merge(home, given)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(json.loads(result.stdout)["changed"])
            new = Path(home) / ".arcforge/secrets.json"
            data = json.loads(new.read_text())
            self.assertEqual(data["gateway"]["password"], "synthetic-made-once")
            self.assertEqual(data["memory"]["openaiKey"], "synthetic-person-added")
            self.assertTrue(old.exists())  # the role removes it after the new config is valid
            self.assertEqual(new.stat().st_mode & 0o777, 0o600)
            self.assertEqual(new.parent.stat().st_mode & 0o777, 0o700)
            self.assertFalse(json.loads(self.merge(home, given).stdout)["changed"])
            old.write_text(json.dumps({"gateway": {"password": "synthetic-stale"}}))
            self.assertEqual(self.merge(home, given).returncode, 0)
            self.assertEqual(json.loads(new.read_text())["gateway"]["password"], "synthetic-made-once")

    def test_target2_only_local_bearer(self):
        given = {**PROVIDER, "backup_passphrase": "synthetic-custody",
                 "target2": {"bearer": "a"*64, "access": {"client_secret": "excluded"}}}
        with tempfile.TemporaryDirectory() as home:
            path = Path(home) / ".arcforge/secrets.json"
            result = self.merge(home, given)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(path.read_text())["target2"], {"apiKey":"a"*64})
            self.assertNotIn("excluded", path.read_text())
            before = path.read_bytes()
            for other in ({"clawrouter_api_key":"cr_fixture"}, {"target2":{"bearer":"b"*64}}):
                self.assertNotEqual(self.merge(home, {**given, **other}).returncode, 0)
                self.assertEqual(path.read_bytes(), before)

    def test_router_key_is_set_replaced_and_kept_and_its_presence_reported(self):
        given = {**PROVIDER, "backup_passphrase": "synthetic-custody"}
        with tempfile.TemporaryDirectory() as home:
            path = Path(home) / ".arcforge/secrets.json"
            result = self.merge(home, given)
            self.assertFalse(json.loads(result.stdout)["clawrouter_key"])
            for key in ("cr_synthetic-one", "cr_synthetic-two"):  # first key, then a rotated key
                result = self.merge(home, {**given, "clawrouter_api_key": key})
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertTrue(json.loads(result.stdout)["clawrouter_key"])
                self.assertEqual(json.loads(path.read_text())["clawrouter"]["apiKey"], key)
            result = self.merge(home, given)  # no key given: the placed key stays
            self.assertTrue(json.loads(result.stdout)["clawrouter_key"])
            self.assertFalse(json.loads(result.stdout)["changed"])
            before = path.read_bytes()
            for bad in ("", " cr_synthetic-x", 5):
                self.assertNotEqual(self.merge(home, {**given, "clawrouter_api_key": bad}).returncode, 0)
                self.assertEqual(path.read_bytes(), before)

    def test_twilio_token_is_set_with_its_sid_and_bad_values_refused(self):
        given = {**PROVIDER, "backup_passphrase": "synthetic-custody"}
        sid, token = "AC" + "1" * 32, "f" * 32
        with tempfile.TemporaryDirectory() as home:
            path = Path(home) / ".arcforge/secrets.json"
            self.assertFalse(json.loads(self.merge(home, given).stdout)["twilio_token"])
            result = self.merge(home, {**given, "twilio_account_sid": sid, "twilio_auth_token": token})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(json.loads(result.stdout)["twilio_token"])
            self.assertEqual(json.loads(path.read_text())["voiceCall"]["twilioAuthToken"], token)
            self.assertNotIn(sid, path.read_text())
            before = path.read_bytes()
            for bad in ({"twilio_auth_token": token}, {"twilio_account_sid": sid},
                        {"twilio_account_sid": "AC1", "twilio_auth_token": token},
                        {"twilio_account_sid": sid, "twilio_auth_token": "short"}):
                self.assertNotEqual(self.merge(home, {**given, **bad}).returncode, 0)
                self.assertEqual(path.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
