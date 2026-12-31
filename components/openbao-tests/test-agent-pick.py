#!/usr/bin/env python3
"""Test the voter pickers: openbao-agent-pick
(templates/openbao-agent-pick.sh.j2) and
bao_any_addr in lib.sh.

Three loopback stand-ins answer sys/health with the codes OpenBao uses: 200
active, 429 unsealed standby, 503 sealed. The rendered script must start the
Agent on the active voter, else on an unsealed standby, and the timer check
must restart the Agent only when its voter is unhealthy and another is not.
"""
import http.server
import os
import shlex
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

import jinja2

ROLE = Path(__file__).resolve().parent


class Health(http.server.BaseHTTPRequestHandler):
    code = 200

    def do_GET(self):  # noqa: N802 (http.server name)
        self.send_response(self.server.code if self.path == "/v1/sys/health" else 404)
        self.end_headers()

    def log_message(self, *args):
        pass


class AgentPick(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.servers = []
        for _ in range(3):
            server = http.server.HTTPServer(("127.0.0.1", 0), Health)
            server.code = 200
            threading.Thread(target=server.serve_forever, daemon=True).start()
            cls.servers.append(server)
        cls.addrs = [f"http://127.0.0.1:{s.server_address[1]}" for s in cls.servers]
        # A voter whose box is gone: nothing listens on this port.
        gone = http.server.HTTPServer(("127.0.0.1", 0), Health)
        cls.gone = f"http://127.0.0.1:{gone.server_address[1]}"
        gone.server_close()

    @classmethod
    def tearDownClass(cls):
        for server in cls.servers:
            server.shutdown()
            server.server_close()

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.dir = Path(self.directory.name)
        env = jinja2.Environment(undefined=jinja2.StrictUndefined, trim_blocks=True)
        env.filters["quote"] = lambda v: shlex.quote(str(v))
        env.filters["dirname"] = os.path.dirname
        template = env.from_string((ROLE / "templates/openbao-agent-pick.sh.j2").read_text())
        self.script = self.dir / "openbao-agent-pick"
        self.script.write_text(template.render(
            ansible_managed="test", openbao_agent_addrs=[self.gone, *self.addrs],
            openbao_agent_addr_file=str(self.dir / "addr.env"), openbao_agent_ca_cert=""))
        # systemctl stand-in: the Agent is active; a restart is written down.
        bin_dir = self.dir / "bin"
        bin_dir.mkdir()
        (bin_dir / "systemctl").write_text(
            '#!/bin/sh\n[ "$1" = restart ] && echo "$2" >>"$SYSTEMCTL_LOG"\nexit 0\n')
        (bin_dir / "systemctl").chmod(0o755)
        self.log = self.dir / "systemctl.log"
        self.env = dict(os.environ, PATH=f"{bin_dir}:{os.environ['PATH']}", SYSTEMCTL_LOG=str(self.log))

    def codes(self, *codes):
        for server, code in zip(self.servers, codes):
            server.code = code

    def run_pick(self, mode):
        return subprocess.run(["bash", str(self.script), mode], env=self.env, capture_output=True, text=True, check=True)

    def chosen(self):
        return (self.dir / "addr.env").read_text().strip().removeprefix("BAO_ADDR=")

    def restarts(self):
        return self.log.read_text().split() if self.log.exists() else []

    def test_start_prefers_the_active_voter(self):
        self.codes(503, 429, 200)
        self.run_pick("start")
        self.assertEqual(self.chosen(), self.addrs[2])

    def test_start_takes_an_unsealed_standby_when_no_voter_is_active(self):
        self.codes(503, 429, 429)
        self.run_pick("start")
        self.assertEqual(self.chosen(), self.addrs[1])

    def test_start_keeps_the_first_voter_when_none_answers(self):
        self.codes(503, 503, 503)
        result = self.run_pick("start")
        self.assertEqual(self.chosen(), self.gone)
        self.assertIn("no voter answers", result.stderr)

    def test_check_leaves_a_healthy_voter_alone(self):
        self.codes(429, 200, 503)
        self.run_pick("start")
        self.codes(429, 429, 503)  # a leader change: the voter is now a standby
        self.run_pick("check")
        self.assertEqual(self.restarts(), [])

    def test_check_restarts_the_agent_when_its_voter_is_sealed(self):
        self.codes(200, 429, 429)
        self.run_pick("start")
        self.assertEqual(self.chosen(), self.addrs[0])
        self.codes(503, 200, 429)
        self.run_pick("check")
        self.assertEqual(self.restarts(), ["openbao-agent.service"])

    def test_check_does_not_restart_when_no_other_voter_answers(self):
        self.codes(200, 503, 503)
        self.run_pick("start")
        self.codes(503, 503, 503)
        result = self.run_pick("check")
        self.assertEqual(self.restarts(), [])
        self.assertIn("no other voter answers", result.stderr)

    def test_check_waits_for_the_first_start_to_write_the_file(self):
        # First rollout: the Agent still runs from the old unit, with no file.
        self.codes(503, 503, 200)
        self.run_pick("check")
        self.assertEqual(self.restarts(), [])


    def any_addr(self):
        lib = ROLE / "lib.sh"
        env = dict(os.environ, OPENBAO_ADDRS=" ".join([self.gone, *self.addrs]))
        return subprocess.run(["bash", "-c", f". {shlex.quote(str(lib))}; bao_any_addr"], env=env,
                              capture_output=True, text=True, check=False)

    def test_lib_any_addr_matches_the_agent_picker(self):
        self.codes(503, 429, 200)
        self.assertEqual(self.any_addr().stdout, self.addrs[2])
        self.codes(429, 503, 429)
        self.assertEqual(self.any_addr().stdout, self.addrs[0])
        self.codes(503, 503, 503)
        result = self.any_addr()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no OpenBao voter answers as unsealed", result.stderr)


if __name__ == "__main__":
    unittest.main()
