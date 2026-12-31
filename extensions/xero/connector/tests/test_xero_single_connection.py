#!/usr/bin/env python3
"""One Xero connection per agent, acting on one pinned organisation.

Self-contained like test_xero_core.py: plain ``test_*`` functions run from
``__main__``. No network, no real Xero, nothing written outside temp dirs.
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Iterator


ROOT = Path(__file__).resolve().parents[4]
SCRIPTS = ROOT / "extensions" / "xero" / "connector" / "scripts"
sys.path.insert(0, str(SCRIPTS))

import xero_single_connection  # noqa: E402

# The identity gate is deny-by-default; approve the fixture identity for this suite.
_APPROVED_EMAILS = Path(tempfile.mkdtemp(prefix="xero-tests-allowlist-")) / "approved-emails.txt"
_APPROVED_EMAILS.write_text("approved@example.test\n", encoding="utf-8")
os.environ.setdefault("ARC_FORGE_XERO_APPROVED_EMAILS_FILE", str(_APPROVED_EMAILS))


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


xero_core = sys.modules.get("xero_core") or _load("xero_core", SCRIPTS / "xero_core.py")


@contextlib.contextmanager
def retired_state(*, registry: bool = False, profile: str | None = None) -> Iterator[Path]:
    """Point the retired-registry check at a temp path; optionally create it."""
    saved_path = xero_single_connection.RETIRED_REGISTRY
    saved_env = {
        key: os.environ.get(key)
        for key in (xero_single_connection.RETIRED_PROFILE_ENV, xero_single_connection.RETIRED_REGISTRY_ENV)
    }
    with tempfile.TemporaryDirectory() as raw:
        path = Path(raw) / "registry.json"
        if registry:
            path.write_text('{"businesses": []}\n', encoding="utf-8")
        xero_single_connection.RETIRED_REGISTRY = path
        for key in saved_env:
            os.environ.pop(key, None)
        if profile is not None:
            os.environ[xero_single_connection.RETIRED_PROFILE_ENV] = profile
        try:
            yield Path(raw)
        finally:
            xero_single_connection.RETIRED_REGISTRY = saved_path
            for key, value in saved_env.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value


def _raises(fn, exc_type, *args, **kwargs) -> str:
    try:
        fn(*args, **kwargs)
    except exc_type as exc:
        return str(exc)
    raise AssertionError(f"expected {exc_type.__name__}")


def test_guard_passes_without_retired_state() -> None:
    with retired_state():
        assert xero_single_connection.retired_state() == []
        xero_single_connection.assert_single_connection()


def test_guard_refuses_leftover_registry() -> None:
    with retired_state(registry=True):
        message = _raises(xero_single_connection.assert_single_connection, xero_single_connection.SingleConnectionError)
        assert "one Xero connection per agent" in message
        assert "tokens.json" in message
        assert "will not choose between businesses" in message


def test_guard_refuses_profile_env() -> None:
    with retired_state(profile="newco"):
        message = _raises(xero_single_connection.assert_single_connection, xero_single_connection.SingleConnectionError)
        assert "XERO_PROFILE" in message


def test_cli_fails_closed_with_leftover_registry() -> None:
    with retired_state(registry=True) as tmp:
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(io.StringIO()):
            code = xero_core.main(["--store", str(tmp / "tokens.json"), "auth", "status"])
        assert code == 1
        assert "one Xero connection per agent" in stderr.getvalue()


def test_cli_has_no_profile_surface() -> None:
    parser = xero_core.build_parser()
    commands = next(a for a in parser._actions if a.dest == "command").choices
    assert "profiles" not in commands
    assert not any("--profile" in a.option_strings for a in parser._actions)


def test_login_pins_the_only_organisation() -> None:
    payload: dict = {}
    note = xero_core.select_active_tenant(payload, [{"tenantId": "org-a"}])
    assert payload["active_tenant_id"] == "org-a"
    assert note["tenant_selection_required"] is False


def test_login_never_picks_from_several_organisations() -> None:
    payload: dict = {}
    note = xero_core.select_active_tenant(payload, [{"tenantId": "org-a"}, {"tenantId": "org-b"}])
    assert not payload.get("active_tenant_id")
    assert note["tenant_selection_required"] is True
    assert "xero tenants use" in note["tenant_selection_message"]


def test_login_keeps_an_existing_pin() -> None:
    payload = {"active_tenant_id": "org-b"}
    note = xero_core.select_active_tenant(payload, [{"tenantId": "org-a"}, {"tenantId": "org-b"}])
    assert payload["active_tenant_id"] == "org-b"
    assert note["tenant_selection_required"] is False


def test_missing_pin_is_cleared_not_replaced() -> None:
    payload = {"active_tenant_id": "org-old"}
    note = xero_core.select_active_tenant(payload, [{"tenantId": "org-new"}])
    assert payload["active_tenant_id"] is None
    assert note["tenant_selection_required"] is True
    assert note["previous_tenant_id"] == "org-old"


def test_resolve_tenant_refuses_without_pin() -> None:
    message = _raises(xero_core.resolve_tenant_id, xero_core.XeroCliError, {"tenants": [{"tenantId": "org-a"}]})
    assert "xero tenants use" in message


def test_resolve_tenant_refuses_pin_missing_from_connection() -> None:
    payload = {"active_tenant_id": "org-old", "tenants": [{"tenantId": "org-a"}, {"tenantId": "org-b"}]}
    message = _raises(xero_core.resolve_tenant_id, xero_core.XeroCliError, payload)
    assert "org-old" in message


def test_resolve_tenant_refuses_other_organisation() -> None:
    payload = {"active_tenant_id": "org-a", "tenants": [{"tenantId": "org-a"}, {"tenantId": "org-b"}]}
    message = _raises(xero_core.resolve_tenant_id, xero_core.XeroCliError, payload, "org-b")
    assert "pinned organisation (org-a)" in message


def test_resolve_tenant_returns_the_pin() -> None:
    payload = {"active_tenant_id": "org-a", "tenants": [{"tenantId": "org-a"}, {"tenantId": "org-b"}]}
    assert xero_core.resolve_tenant_id(payload) == "org-a"
    assert xero_core.resolve_tenant_id(payload, "org-a") == "org-a"
    assert xero_core.resolve_tenant_id({"active_tenant_id": "org-a"}) == "org-a"


def test_auth_token_refuses_other_organisation() -> None:
    with retired_state() as tmp:
        store_path = tmp / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "access_token": "token",
                "refresh_token": "refresh",
                "xero_user_email": "approved@example.test",
                "expires_at": xero_core.utc_seconds() + 3600,
                "active_tenant_id": "org-a",
                "tenants": [{"tenantId": "org-a"}, {"tenantId": "org-b"}],
            }
        )
        stderr = io.StringIO()
        stdout = io.StringIO()
        with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(stdout):
            code = xero_core.main(["--store", str(store_path), "auth", "token", "--tenant-id", "org-b"])
        assert code == 1
        assert "org-b" in stderr.getvalue()
        assert "token" not in stdout.getvalue()


def test_aggregator_has_one_connection_and_refuses_leftover_registry() -> None:
    agg = _load("xero_mcp_single_connection_test", SCRIPTS / "xero_mcp.py")
    assert [b.label for b in agg._backends] == ["xero-official", "xero-workflows"]
    assert not hasattr(agg, "_plan_businesses")
    with retired_state(registry=True):
        reply = agg._handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        assert reply["error"]["code"] == -32000
        assert "one Xero connection per agent" in reply["error"]["message"]
        assert all(b._child is None for b in agg._backends)
        health = agg.health_payload()
        assert health["status"] == "refused"


def test_workflow_tools_do_not_take_a_tenant() -> None:
    workflows = sys.modules.get("xero_workflows_mcp") or _load("xero_workflows_mcp", SCRIPTS / "xero_workflows_mcp.py")
    for tool in workflows.TOOLS:
        schema = tool.get("inputSchema") or {}
        assert "tenant_id" not in schema.get("properties", {}), tool["name"]
        assert "tenant_id" not in schema.get("required", []), tool["name"]


def main() -> int:
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("xero single-connection tests passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
