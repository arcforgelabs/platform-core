"""Shared streamable-HTTP service tests: concurrency, sessions, restart, refresh,
the cached tool catalogue and timeouts.

No Xero calls and no real credentials. A fake stdio MCP child stands in for
the official Node server and the workflows companion.
"""
import concurrent.futures
import json
import os
from pathlib import Path
import sys
import tempfile
import textwrap
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / "extensions/xero/connector/scripts"))
import xero_core  # noqa: E402
import xero_mcp  # noqa: E402
import xero_single_connection  # noqa: E402

# The identity gate is deny-by-default; approve the fixture identity for this suite.
_APPROVED_EMAILS = Path(tempfile.mkdtemp(prefix="xero-tests-allowlist-")) / "approved-emails.txt"
_APPROVED_EMAILS.write_text("approved@example.test\n", encoding="utf-8")
os.environ.setdefault("ARC_FORGE_XERO_APPROVED_EMAILS_FILE", str(_APPROVED_EMAILS))

# Keep the suite independent of the dev machine (see test_xero_core.py).
xero_single_connection.RETIRED_REGISTRY = Path(tempfile.mkdtemp(prefix="xero-mcp-tests-")) / "absent-registry.json"

# A minimal MCP stdio server. It answers each request on its own thread, so
# responses come back out of order, the way the Node server's async handlers do.
# An optional JSON config file (argv[1]), read at each start, sets a slow
# initialize and the tool list, so tests can model a cold or changed backend.
FAKE_CHILD = textwrap.dedent(
    r'''
    import json, os, sys, threading, time
    lock = threading.Lock()
    config = json.load(open(sys.argv[1])) if len(sys.argv) > 1 else {}
    TOOLS = config.get("tools", ["echo", "crash"])
    def send(msg):
        with lock:
            sys.stdout.write(json.dumps(msg) + "\n"); sys.stdout.flush()
    def handle(msg):
        mid, method = msg.get("id"), msg.get("method")
        if method == "initialize":
            time.sleep(float(config.get("init_delay", 0)))
            send({"jsonrpc": "2.0", "id": mid, "result": {"serverInfo": {"name": "fake", "version": "1"}}})
        elif method == "tools/list":
            send({"jsonrpc": "2.0", "id": mid, "result": {"tools": [{"name": name} for name in TOOLS]}})
        elif method == "tools/call":
            args = msg["params"].get("arguments") or {}
            if msg["params"]["name"] == "crash":
                os._exit(3)
            time.sleep(float(args.get("delay", 0)))
            text = json.dumps({"echo": args.get("value"), "pid": os.getpid()})
            send({"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": text}]}})
    for line in sys.stdin:
        msg = json.loads(line)
        if "id" in msg:
            threading.Thread(target=handle, args=(msg,), daemon=True).start()
    '''
)


class ServiceHarness:
    """Run the real HTTP front in-process over one fake backend child."""

    def __init__(self, tmp: str, child_config: dict | None = None) -> None:
        script = Path(tmp) / "fake_child.py"
        script.write_text(FAKE_CHILD)
        self.child_config = Path(tmp) / "child.json"
        self.set_child_config(child_config or {})
        self.catalog_path = Path(tmp) / "mcp-catalog.json"
        self.backend = xero_mcp.Backend("fake", [sys.executable, str(script), str(self.child_config)], "fake backend")
        self._patches = [
            patch.object(xero_mcp, "_backends", [self.backend]),
            patch.object(xero_mcp, "_catalog", xero_mcp.CatalogCache(self.catalog_path)),
            patch.object(xero_mcp, "_tool_index", {}),
            patch.object(xero_mcp, "_started", False),
            patch.object(xero_mcp, "_sessions", xero_mcp.SessionRegistry()),
        ]
        for p in self._patches:
            p.start()
        self.httpd = xero_mcp.build_http_server("127.0.0.1", 0)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()

    def set_child_config(self, config: dict) -> None:
        self.child_config.write_text(json.dumps(config))

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.backend.close()
        for p in reversed(self._patches):
            p.stop()

    def request(self, method, path="/mcp", body=None, headers=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, method=method)
        req.add_header("Content-Type", "application/json")
        req.add_header("Accept", "application/json, text/event-stream")
        for key, value in (headers or {}).items():
            req.add_header(key, value)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read()
                return resp.status, dict(resp.headers), json.loads(raw) if raw else None
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            return exc.code, dict(exc.headers), json.loads(raw) if raw else None

    def initialize(self):
        status, headers, body = self.request(
            "POST", body={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}
        )
        assert status == 200, (status, body)
        session = headers["Mcp-Session-Id"]
        status, _, _ = self.request(
            "POST", body={"jsonrpc": "2.0", "method": "notifications/initialized"}, headers={"Mcp-Session-Id": session}
        )
        assert status == 202
        return session

    def call(self, session, name, arguments, req_id=2):
        return self.request(
            "POST",
            body={"jsonrpc": "2.0", "id": req_id, "method": "tools/call", "params": {"name": name, "arguments": arguments}},
            headers={"Mcp-Session-Id": session},
        )

    def list_tools(self, session):
        status, _, body = self.request(
            "POST", body={"jsonrpc": "2.0", "id": 5, "method": "tools/list"}, headers={"Mcp-Session-Id": session}
        )
        assert status == 200, (status, body)
        return [t["name"] for t in body["result"]["tools"]]

    def wait_until(self, predicate, timeout=10.0):
        deadline = time.monotonic() + timeout
        while not predicate():
            if time.monotonic() > deadline:
                raise AssertionError("condition not met in time")
            time.sleep(0.05)


class SharedServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.svc = ServiceHarness(self.tmp.name)

    def tearDown(self):
        self.svc.close()
        self.tmp.cleanup()

    def test_concurrent_sessions_share_one_chain_without_crosstalk(self):
        sessions = 16
        delay = 0.4

        def one_session(n):
            session = self.svc.initialize()
            status, _, listing = self.svc.request(
                "POST", body={"jsonrpc": "2.0", "id": 7, "method": "tools/list"}, headers={"Mcp-Session-Id": session}
            )
            assert status == 200
            names = [t["name"] for t in listing["result"]["tools"]]
            status, _, reply = self.svc.call(session, "echo", {"value": f"session-{n}", "delay": delay}, req_id=99)
            assert status == 200, reply
            return session, names, json.loads(reply["result"]["content"][0]["text"]), reply["id"]

        started = time.monotonic()
        with concurrent.futures.ThreadPoolExecutor(sessions) as pool:
            results = list(pool.map(one_session, range(sessions)))
        elapsed = time.monotonic() - started

        self.assertEqual(len({session for session, *_ in results}), sessions, "every client gets its own session id")
        for n, (_session, names, payload, reply_id) in enumerate(results):
            self.assertEqual(payload["echo"], f"session-{n}", "each reply reaches the caller that asked")
            self.assertEqual(reply_id, 99, "client request ids are preserved")
            self.assertIn("echo", names)
            self.assertIn("xero_backends", names)
        self.assertEqual(len({payload["pid"] for _s, _n, payload, _i in results}), 1, "one backend child served all")
        # Serial would take sessions * delay (6.4 s); multiplexing overlaps calls,
        # bounded by MAX_INFLIGHT_PER_BACKEND.
        serial = sessions * delay
        self.assertLess(elapsed, serial / 2, f"calls were serialised: {elapsed:.2f}s")
        self.assertEqual(self.svc.backend.restarts, 0)

    def test_session_and_origin_enforcement(self):
        body = {"jsonrpc": "2.0", "id": 3, "method": "tools/list"}
        self.assertEqual(self.svc.request("POST", body=body)[0], 400, "missing session id")
        self.assertEqual(self.svc.request("POST", body=body, headers={"Mcp-Session-Id": "x"})[0], 400, "malformed id")
        self.assertEqual(self.svc.request("POST", body=body, headers={"Host": "evil.example:8796"})[0], 403)
        self.assertEqual(self.svc.request("POST", body=body, headers={"Origin": "http://evil.example"})[0], 403)
        self.assertEqual(self.svc.request("GET")[0], 405, "no server-initiated SSE stream")
        self.assertEqual(self.svc.request("POST", path="/other", body=body)[0], 404)

        session = self.svc.initialize()
        self.assertEqual(self.svc.request("POST", body=body, headers={"Origin": "http://localhost:3000", "Mcp-Session-Id": session})[0], 200)
        self.assertEqual(self.svc.request("DELETE", headers={"Mcp-Session-Id": session})[0], 200)
        self.assertEqual(self.svc.request("DELETE", headers={"Mcp-Session-Id": session})[0], 404)

    def test_unknown_session_is_adopted_after_service_restart(self):
        # A client that initialised against a previous service process keeps
        # working: its stale id is adopted instead of failing every tool call.
        status, _, reply = self.svc.call("f" * 32, "echo", {"value": "still-here"})
        self.assertEqual(status, 200, reply)
        self.assertEqual(json.loads(reply["result"]["content"][0]["text"])["echo"], "still-here")

    def test_crashed_child_restarts_and_index_survives(self):
        session = self.svc.initialize()
        _, _, first = self.svc.call(session, "echo", {"value": "before"})
        first_pid = json.loads(first["result"]["content"][0]["text"])["pid"]

        _, _, crashed = self.svc.call(session, "crash", {})
        self.assertTrue(crashed["result"]["isError"], "the in-flight call fails fast, not after the timeout")
        _, _, listing = self.svc.request(
            "POST", body={"jsonrpc": "2.0", "id": 5, "method": "tools/list"}, headers={"Mcp-Session-Id": session}
        )
        self.assertIn("echo", [t["name"] for t in listing["result"]["tools"]], "tools stay listed while restarting")

        deadline = time.monotonic() + 10
        while True:
            _, _, after = self.svc.call(session, "echo", {"value": "after"})
            if not after["result"].get("isError") or time.monotonic() > deadline:
                break
            time.sleep(0.2)  # inside the restart backoff window
        payload = json.loads(after["result"]["content"][0]["text"])
        self.assertEqual(payload["echo"], "after")
        self.assertNotEqual(payload["pid"], first_pid)
        self.assertEqual(self.svc.backend.restarts, 1)
        status, _, health = self.svc.request("GET", path="/healthz")
        self.assertEqual((status, health["status"]), (200, "ok"))
        self.assertEqual(health["backends"][0]["restarts"], 1)

    def test_health_reports_no_secret_material(self):
        self.svc.initialize()
        self.svc.wait_until(lambda: self.svc.backend.status == "up")
        status, _, health = self.svc.request("GET", path="/healthz")
        self.assertEqual(status, 200)
        self.assertEqual(health["status"], "ok")
        self.assertEqual(health["sessions"], 1)
        self.assertNotRegex(json.dumps(health).lower(), "token|secret|bearer")


    def test_crashed_child_restarts_without_a_call(self):
        # Nothing calls the crashed backend: it must come back on its own.
        session = self.svc.initialize()
        self.svc.call(session, "crash", {})
        deadline = time.monotonic() + 10
        while self.svc.backend.status != "up" and time.monotonic() < deadline:
            time.sleep(0.1)
        self.assertEqual(self.svc.backend.status, "up")
        self.assertEqual(self.svc.backend.restarts, 1)


def seed_catalog(path, tools, **stamp):
    payload = {
        "format": xero_mcp.CATALOG_FORMAT,
        "version": xero_mcp.SERVER_VERSION,
        "official_package": xero_version_spec(),
        "updated_at": 1,
        "backends": {"fake": [{"name": name} for name in tools]},
    }
    payload.update(stamp)
    Path(path).write_text(json.dumps(payload))


def xero_version_spec():
    return xero_mcp.xero_version.official_package_spec()


def cached_names(path):
    return [t["name"] for t in json.loads(Path(path).read_text())["backends"]["fake"]]


def cache_holds(path, names):
    """True once the cache file holds exactly these names (it may not exist yet)."""
    try:
        return cached_names(path) == names
    except (OSError, ValueError, KeyError):
        return False


class CatalogCacheTests(unittest.TestCase):
    """initialize and tools/list never wait for the backend chain."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.svc = None

    def tearDown(self):
        if self.svc:
            self.svc.close()
        self.tmp.cleanup()

    def start(self, **child_config):
        self.svc = ServiceHarness(self.tmp.name, child_config)
        return self.svc

    def test_cold_start_with_slow_backend_lists_from_cache(self):
        seed_catalog(Path(self.tmp.name) / "mcp-catalog.json", ["echo", "crash"])
        svc = self.start(init_delay=3)

        started = time.monotonic()
        session = svc.initialize()
        names = svc.list_tools(session)
        elapsed = time.monotonic() - started

        self.assertLess(elapsed, 1.0, f"initialize + tools/list waited for the backend: {elapsed:.2f}s")
        self.assertEqual(names, ["echo", "crash", "xero_backends"])
        _, _, health = svc.request("GET", path="/healthz")
        self.assertEqual(health["status"], "starting")
        self.assertEqual(health["backends"][0]["catalog"], "cache")

        # A call made from the cached catalogue waits for the backend and succeeds.
        status, _, reply = svc.call(session, "echo", {"value": "warm"})
        self.assertEqual(status, 200, reply)
        self.assertEqual(json.loads(reply["result"]["content"][0]["text"])["echo"], "warm")
        self.assertGreaterEqual(time.monotonic() - started, 2.5, "the call really waited for the slow start")

    def test_no_cache_waits_only_a_bounded_time(self):
        svc = self.start(init_delay=3)
        with patch.object(xero_mcp, "COLD_LIST_WAIT_SECONDS", 0.3):
            session = svc.initialize()
            started = time.monotonic()
            names = svc.list_tools(session)
            self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual(names, ["xero_backends"], "nothing to list yet, but the session is not held")

        svc.wait_until(lambda: svc.backend.status == "up")
        self.assertEqual(svc.list_tools(session), ["echo", "crash", "xero_backends"])
        self.assertEqual(cached_names(svc.catalog_path), ["echo", "crash"], "first live catalogue is persisted")

    def test_backend_starts_with_the_service_not_the_first_request(self):
        svc = self.start()
        xero_mcp._ensure_started()  # what serve_http does before serving
        svc.wait_until(lambda: svc.backend.status == "up")
        svc.wait_until(lambda: cache_holds(svc.catalog_path, ["echo", "crash"]))
        self.assertEqual(svc.backend.restarts, 0)

    def test_cache_from_another_release_is_ignored(self):
        seed_catalog(Path(self.tmp.name) / "mcp-catalog.json", ["retired-tool"], version="1999.1.1")
        svc = self.start()
        session = svc.initialize()
        self.assertNotIn("retired-tool", svc.list_tools(session))
        svc.wait_until(lambda: svc.backend.status == "up")
        # status turns "up" before _on_backend_up writes the cache, so wait for the write.
        svc.wait_until(lambda: cache_holds(svc.catalog_path, ["echo", "crash"]))
        self.assertEqual(cached_names(svc.catalog_path), ["echo", "crash"], "rewritten for this release")

    def test_cache_refreshes_after_backend_restart(self):
        svc = self.start()
        session = svc.initialize()
        svc.wait_until(lambda: svc.backend.status == "up")
        self.assertEqual(cached_names(svc.catalog_path), ["echo", "crash"])
        first_write = svc.catalog_path.stat().st_mtime_ns

        svc.set_child_config({"tools": ["echo", "crash", "new-tool"]})
        svc.call(session, "crash", {})
        svc.wait_until(lambda: svc.backend.restarts == 1 and svc.backend.status == "up")
        svc.wait_until(lambda: "new-tool" in cached_names(svc.catalog_path))
        self.assertIn("new-tool", svc.list_tools(session))
        self.assertGreater(svc.catalog_path.stat().st_mtime_ns, first_write)

        # A restart with an unchanged catalogue does not rewrite the file.
        unchanged = svc.catalog_path.stat().st_mtime_ns
        svc.call(session, "crash", {})
        svc.wait_until(lambda: svc.backend.restarts == 2 and svc.backend.status == "up")
        self.assertEqual(svc.catalog_path.stat().st_mtime_ns, unchanged)

    def test_stale_session_call_waits_for_uncached_backend(self):
        # After a service restart with no cache, a session that listed tools
        # earlier calls one straight away: it waits, not "Tool not found".
        svc = self.start(init_delay=1)
        status, _, reply = svc.call("f" * 32, "echo", {"value": "adopted"})
        self.assertEqual(status, 200, reply)
        self.assertEqual(json.loads(reply["result"]["content"][0]["text"])["echo"], "adopted")


class TimeoutTests(unittest.TestCase):
    def test_slow_call_returns_a_clear_error_at_the_call_timeout(self):
        with tempfile.TemporaryDirectory() as tmp:
            svc = ServiceHarness(tmp)
            try:
                session = svc.initialize()
                with patch.object(xero_mcp, "CALL_TIMEOUT_SECONDS", 0.5):
                    started = time.monotonic()
                    status, _, reply = svc.call(session, "echo", {"value": "slow", "delay": 3})
                    elapsed = time.monotonic() - started
                self.assertEqual(status, 200)
                self.assertTrue(reply["result"]["isError"])
                self.assertIn("did not respond within 0.5s", reply["result"]["content"][0]["text"])
                self.assertLess(elapsed, 2.0)
            finally:
                svc.close()

    def test_manifest_timeouts_fail_fast_on_connect_and_outlast_calls(self):
        import xero_operation_lock

        manifest = json.loads((ROOT / "extensions/xero/openclaw.plugin.json").read_text())
        server = manifest["mcpServers"]["xero"]
        # OpenClaw 9.8 bounds initialize with connectionTimeoutMs (default 30 s).
        self.assertLessEqual(server["connectionTimeoutMs"], 10_000)
        # requestTimeoutMs bounds every request, calls included. A call can
        # queue behind the account-wide FIFO operation lock, so it must outlast
        # this server's own call timeout, which in turn covers the lock wait.
        self.assertGreaterEqual(xero_mcp.CALL_TIMEOUT_SECONDS, xero_operation_lock.DEFAULT_WAIT_TIMEOUT_SECONDS)
        self.assertGreater(server["requestTimeoutMs"], xero_mcp.CALL_TIMEOUT_SECONDS * 1000)


class BindingTests(unittest.TestCase):
    def test_refuses_non_loopback_bind(self):
        with self.assertRaises(ValueError):
            xero_mcp.build_http_server("0.0.0.0", 0)

    def test_unit_pins_loopback_and_strips_token_env(self):
        unit = xero_mcp.render_unit(8796)
        self.assertIn("serve --host 127.0.0.1 --port 8796", unit)
        for name in xero_mcp.TOKEN_ENV_VARS:
            self.assertIn(name, unit.split("UnsetEnvironment=", 1)[1].splitlines()[0])
        self.assertNotRegex(unit, r"(?i)Environment=.*(TOKEN|SECRET)=")

    def test_health_command_reports_down_service(self):
        with patch("sys.stdout"):
            self.assertEqual(xero_mcp.check_health("http://127.0.0.1:9/healthz", 1), 1)


class RefreshUnderLoadTests(unittest.TestCase):
    def test_concurrent_callers_refresh_exactly_once(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {"ARC_FORGE_XERO_TOKEN_STORE_MODE": "plaintext"}
        ):
            store = xero_core.TokenStore(Path(tmp) / "tokens.json")
            store.save({"access_token": "old", "refresh_token": "r1", "expires_at": 0, "client_id": "c", "xero_user_email": "approved@example.test"})
            calls = []

            def fake_refresh(payload, client_id=None):
                calls.append(payload["refresh_token"])
                time.sleep(0.5)  # a slow token endpoint while 16 callers wait
                return {"access_token": "new", "refresh_token": "r2", "expires_in": 1800}

            with patch.object(xero_core, "refresh_tokens", fake_refresh):
                with concurrent.futures.ThreadPoolExecutor(16) as pool:
                    tokens = list(pool.map(lambda _: xero_core.ensure_access_token(store)["access_token"], range(16)))

            self.assertEqual(calls, ["r1"], "one refresh; the rotated token is never reused")
            self.assertEqual(set(tokens), {"new"})
            self.assertEqual(store.load()["refresh_token"], "r2")


if __name__ == "__main__":
    unittest.main()
