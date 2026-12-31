#!/usr/bin/env python3
"""Tests for the local Xero core CLI helpers."""

from __future__ import annotations

import base64
import contextlib
import datetime as dt
import importlib.machinery
import importlib.util
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import time
import types
import urllib.parse
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa


ROOT = Path(__file__).resolve().parents[4]
MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_core.py"
MCP_MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_mcp_local.py"
PLUGIN_MCP_MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_workflows_mcp.py"
RULES_MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_finance_rules.py"
LOCK_MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_operation_lock.py"
SMOKE_MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_smoke.py"
VALIDATE_MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "validate-xero"
CLI = ROOT / "extensions" / "xero" / "connector" / "cli" / "xero"
SMOKE_CLI = ROOT / "extensions" / "xero" / "connector" / "cli" / "xero-smoke"
INSTALLER = ROOT / "extensions" / "xero" / "scripts" / "install-xero-plugin"
sys.path.insert(0, str(MODULE_PATH.parent))

# Keep the suite independent of the dev machine: the retired-registry guard
# looks at a guaranteed-absent path. The guard itself is covered in
# test_xero_single_connection.py.
import xero_single_connection  # noqa: E402

xero_single_connection.RETIRED_REGISTRY = Path(tempfile.mkdtemp(prefix="xero-core-tests-")) / "absent-registry.json"
_TEST_APPROVED_EMAILS = Path(tempfile.mkdtemp(prefix="xero-core-allowlist-")) / "approved-emails.txt"
_TEST_APPROVED_EMAILS.write_text("approved@example.test\n", encoding="utf-8")
os.environ.setdefault("ARC_FORGE_XERO_APPROVED_EMAILS_FILE", str(_TEST_APPROVED_EMAILS))

spec = importlib.util.spec_from_file_location("xero_core", MODULE_PATH)
assert spec and spec.loader
xero_core = importlib.util.module_from_spec(spec)
sys.modules["xero_core"] = xero_core
spec.loader.exec_module(xero_core)

mcp_spec = importlib.util.spec_from_file_location("xero_mcp_local", MCP_MODULE_PATH)
assert mcp_spec and mcp_spec.loader
xero_mcp_local = importlib.util.module_from_spec(mcp_spec)
sys.modules["xero_mcp_local"] = xero_mcp_local
mcp_spec.loader.exec_module(xero_mcp_local)

plugin_mcp_spec = importlib.util.spec_from_file_location("xero_workflows_mcp", PLUGIN_MCP_MODULE_PATH)
assert plugin_mcp_spec and plugin_mcp_spec.loader
xero_workflows_mcp = importlib.util.module_from_spec(plugin_mcp_spec)
sys.modules["xero_workflows_mcp"] = xero_workflows_mcp
plugin_mcp_spec.loader.exec_module(xero_workflows_mcp)

rules_spec = importlib.util.spec_from_file_location("xero_finance_rules", RULES_MODULE_PATH)
assert rules_spec and rules_spec.loader
xero_finance_rules = importlib.util.module_from_spec(rules_spec)
sys.modules["xero_finance_rules"] = xero_finance_rules
rules_spec.loader.exec_module(xero_finance_rules)

lock_spec = importlib.util.spec_from_file_location("xero_operation_lock", LOCK_MODULE_PATH)
assert lock_spec and lock_spec.loader
xero_operation_lock = importlib.util.module_from_spec(lock_spec)
sys.modules["xero_operation_lock"] = xero_operation_lock
lock_spec.loader.exec_module(xero_operation_lock)

smoke_spec = importlib.util.spec_from_file_location("xero_smoke", SMOKE_MODULE_PATH)
assert smoke_spec and smoke_spec.loader
xero_smoke = importlib.util.module_from_spec(smoke_spec)
sys.modules["xero_smoke"] = xero_smoke
smoke_spec.loader.exec_module(xero_smoke)

validate_loader = importlib.machinery.SourceFileLoader("xero_validate", str(VALIDATE_MODULE_PATH))
validate_spec = importlib.util.spec_from_loader("xero_validate", validate_loader)
assert validate_spec and validate_spec.loader
xero_validate = importlib.util.module_from_spec(validate_spec)
sys.modules["xero_validate"] = xero_validate
validate_spec.loader.exec_module(xero_validate)


_TEST_RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def signed_xero_id_token(
    email: str,
    *,
    client_id: str = "public-client-123456",
    issuer: str = "https://identity.xero.com",
    kid: str = "test-key-1",
    private_key: rsa.RSAPrivateKey = _TEST_RSA_KEY,
) -> tuple[str, dict[str, object]]:
    header = {"alg": "RS256", "typ": "JWT", "kid": kid}
    claims = {
        "iss": issuer,
        "aud": client_id,
        "exp": xero_core.utc_seconds() + 300,
        "email": email,
    }
    signing_input = ".".join(
        xero_core.b64url(json.dumps(part, separators=(",", ":")).encode())
        for part in (header, claims)
    ).encode("ascii")
    signature = private_key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())
    public_numbers = private_key.public_key().public_numbers()
    jwks = {
        "keys": [
            {
                "kty": "RSA",
                "use": "sig",
                "alg": "RS256",
                "kid": kid,
                "n": xero_core.b64url(public_numbers.n.to_bytes((public_numbers.n.bit_length() + 7) // 8, "big")),
                "e": xero_core.b64url(public_numbers.e.to_bytes((public_numbers.e.bit_length() + 7) // 8, "big")),
            }
        ]
    }
    return f"{signing_input.decode('ascii')}.{xero_core.b64url(signature)}", jwks


def install_test_xero_jwks(jwks: dict[str, object]) -> None:
    keys = {str(item["kid"]): item for item in jwks["keys"]}  # type: ignore[index]
    xero_core._xero_jwks_cache = (xero_core.utc_seconds() + 3600, keys)


def run_cli(*args: str, store: Path) -> subprocess.CompletedProcess[str]:
    env = {
        **os.environ,
        "XERO_TOKEN_STORE": str(store),
        "ARC_FORGE_XERO_APPROVED_EMAILS_FILE": os.environ.get(
            "ARC_FORGE_XERO_APPROVED_EMAILS_FILE", str(_TEST_APPROVED_EMAILS)
        ),
    }
    return subprocess.run(
        [str(CLI), *args],
        cwd=ROOT,
        env=env,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )


@contextlib.contextmanager
def temporary_env(**values: str) -> object:
    previous = {key: os.environ.get(key) for key in values}
    try:
        for key, value in values.items():
            os.environ[key] = value
        yield
    finally:
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def test_pkce_challenge_is_deterministic_and_urlsafe() -> None:
    verifier = "abc123_verifier"
    challenge = xero_core.create_code_challenge(verifier)
    assert challenge == xero_core.create_code_challenge(verifier)
    assert "=" not in challenge
    assert "+" not in challenge
    assert "/" not in challenge


def test_resolve_scope_collapses_whitespace() -> None:
    """resolve_scope collapses newlines/tabs/space-runs to single spaces and drops empties."""
    messy = "openid\nprofile\t  email\n\noffline_access"
    resolved = xero_core.resolve_scope(messy)
    assert resolved == "openid profile email offline_access"
    # No stray whitespace tokens.
    assert "\n" not in resolved and "\t" not in resolved
    assert "  " not in resolved


def test_resolve_scope_accepts_unknown_but_wellformed_scope() -> None:
    """Off-catalogue but well-formed scopes are accepted (Xero adds scopes over
    time and vets them at consent; a closed allowlist would wrongly reject them)."""
    resolved = xero_core.resolve_scope("openid payroll.payslip files.read")
    assert "payroll.payslip" in resolved
    assert "files.read" in resolved


def test_resolve_scope_rejects_malformed_token() -> None:
    """resolve_scope raises a legible error on a malformed (wrong-shape) token."""
    try:
        xero_core.resolve_scope("openid bad!token")
    except xero_core.XeroCliError as exc:
        assert "bad!token" in str(exc)
        return
    raise AssertionError("expected XeroCliError for malformed scope token")


def test_resolve_scope_default_is_valid() -> None:
    """The DEFAULT_SCOPE must pass its own validation (no unknown tokens)."""
    resolved = xero_core.resolve_scope(None)
    assert "accounting.invoices" in resolved
    assert "openid" in resolved


def test_scope_bundles_define_payroll_read_and_core_accounting() -> None:
    assert "payroll-read" in xero_core.SCOPE_BUNDLES
    assert "core-accounting" in xero_core.SCOPE_BUNDLES
    payroll_read = xero_core.SCOPE_BUNDLES["payroll-read"]
    assert "payroll.employees.read" in payroll_read
    assert "payroll.payruns.read" in payroll_read
    assert "payroll.payslip.read" in payroll_read
    assert "payroll.settings.read" in payroll_read
    # core-accounting mirrors DEFAULT_SCOPE accounting scopes (no OIDC scopes).
    core = xero_core.SCOPE_BUNDLES["core-accounting"]
    assert "accounting.invoices" in core
    assert "openid" not in core


def test_resolve_scope_with_bundles_unions_granted_and_bundle() -> None:
    """--add unions currently-granted scopes with the named bundle + base OIDC scopes."""
    granted = "openid profile email offline_access accounting.invoices accounting.invoices.read"
    resolved = xero_core.resolve_scope_with_bundles(
        scope=None, add_bundles="payroll-read", granted=granted
    )
    tokens = set(resolved.split())
    # Existing consent preserved.
    assert "accounting.invoices" in tokens
    # Bundle added.
    assert "payroll.payruns.read" in tokens
    assert "payroll.employees.read" in tokens
    # Base OIDC always present.
    assert {"openid", "profile", "email", "offline_access"} <= tokens


def test_resolve_scope_with_bundles_preserves_offcatalogue_grant() -> None:
    """--add must NOT narrow consent: a granted scope outside the local catalogue
    (Xero vetted it at grant time) is preserved on re-consent."""
    granted = "openid accounting.transactions payroll.payslip"
    resolved = xero_core.resolve_scope_with_bundles(
        scope=None, add_bundles="payroll-read", granted=granted
    )
    tokens = set(resolved.split())
    assert "accounting.transactions" in tokens  # off-catalogue grant kept
    assert "payroll.payslip" in tokens          # off-catalogue grant kept
    assert "payroll.payruns.read" in tokens     # bundle still added


def test_resolve_scope_with_bundles_scope_is_escape_hatch() -> None:
    """An explicit --scope overrides --add entirely."""
    resolved = xero_core.resolve_scope_with_bundles(
        scope="openid profile", add_bundles="payroll-read", granted="accounting.invoices"
    )
    assert resolved == "openid profile"


def test_resolve_scope_with_bundles_rejects_unknown_bundle() -> None:
    try:
        xero_core.resolve_scope_with_bundles(scope=None, add_bundles="not-a-bundle", granted=None)
    except xero_core.XeroCliError as exc:
        assert "not-a-bundle" in str(exc)
        return
    raise AssertionError("expected XeroCliError for unknown bundle name")


def test_journals_read_not_in_default_scope() -> None:
    """accounting.journals.read must NOT be in DEFAULT_SCOPE (granular connections reject it)."""
    default_tokens = set(xero_core.DEFAULT_SCOPE.split())
    assert "accounting.journals.read" not in default_tokens, (
        "accounting.journals.read must be removed from DEFAULT_SCOPE so granular-scope "
        "connections do not receive invalid_scope on fresh auth login"
    )


def test_core_accounting_bundle_does_not_contain_journals_read() -> None:
    """core-accounting (derived from DEFAULT_SCOPE) must not inherit accounting.journals.read."""
    core = xero_core.SCOPE_BUNDLES["core-accounting"]
    assert "accounting.journals.read" not in core, (
        "core-accounting bundle must not contain accounting.journals.read — "
        "it is derived from DEFAULT_SCOPE which no longer includes it"
    )


def test_journals_broad_bundle_exists_and_contains_exactly_journals_read() -> None:
    """journals-broad bundle must exist and contain exactly accounting.journals.read."""
    assert "journals-broad" in xero_core.SCOPE_BUNDLES, "journals-broad bundle must be defined in SCOPE_BUNDLES"
    journals_broad = xero_core.SCOPE_BUNDLES["journals-broad"]
    assert journals_broad == frozenset(["accounting.journals.read"]), (
        f"journals-broad must contain exactly accounting.journals.read, got: {journals_broad}"
    )


def test_resolve_scope_with_bundles_journals_broad_adds_journals_read() -> None:
    """--add journals-broad must union accounting.journals.read onto a granular grant."""
    # Simulate a granular-scope connection that does NOT have journals.read
    granted = (
        "openid profile email offline_access "
        "accounting.invoices accounting.invoices.read "
        "accounting.contacts accounting.contacts.read"
    )
    resolved = xero_core.resolve_scope_with_bundles(
        scope=None, add_bundles="journals-broad", granted=granted
    )
    tokens = set(resolved.split())
    assert "accounting.journals.read" in tokens
    # Existing grants are preserved
    assert "accounting.invoices" in tokens
    assert {"openid", "profile", "email", "offline_access"} <= tokens


def test_journals_read_still_in_known_scopes() -> None:
    """accounting.journals.read must remain in KNOWN_SCOPES so resolve_scope does not reject it."""
    assert "accounting.journals.read" in xero_core.KNOWN_SCOPES, (
        "accounting.journals.read must stay in KNOWN_SCOPES (via journals-broad bundle) "
        "so resolve_scope does not raise XeroCliError when the scope is requested"
    )


def test_auth_login_pkce_flow_stores_tokens_and_active_tenant() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        opened_urls: list[str] = []
        outputs: list[dict[str, object]] = []
        exchanges: list[dict[str, str]] = []
        fetched_tokens: list[str] = []
        original_find_open_port = xero_core.find_open_port
        original_create_state = xero_core.create_state
        original_create_code_verifier = xero_core.create_code_verifier
        original_wait_for_callback = xero_core.wait_for_callback
        original_exchange = xero_core.exchange_authorization_code
        original_fetch_connections = xero_core.fetch_connections
        original_webbrowser_open = xero_core.webbrowser.open
        original_write_json = xero_core.write_json

        def fake_exchange_authorization_code(*, client_id: str, code: str, redirect_uri: str, code_verifier: str) -> dict[str, object]:
            exchanges.append(
                {
                    "client_id": client_id,
                    "code": code,
                    "redirect_uri": redirect_uri,
                    "code_verifier": code_verifier,
                }
            )
            id_token, jwks = signed_xero_id_token("approved@example.test")
            install_test_xero_jwks(jwks)
            return {
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "id_token": id_token,
                "token_type": "Bearer",
                "expires_in": 1800,
                "scope": xero_core.DEFAULT_SCOPE,
            }

        def fake_fetch_connections(access_token: str) -> list[dict[str, object]]:
            fetched_tokens.append(access_token)
            return [
                {
                    "tenantId": "tenant-1",
                    "tenantName": "Demo Company",
                    "tenantType": "ORGANISATION",
                }
            ]

        pending_dir = Path(temp_dir) / "oauth-pending"
        approved_emails = Path(temp_dir) / "approved-emails.txt"
        approved_emails.write_text("approved@example.test\n", encoding="utf-8")
        os.environ["ARC_FORGE_XERO_OAUTH_PENDING_DIR"] = str(pending_dir)
        os.environ["ARC_FORGE_XERO_APPROVED_EMAILS_FILE"] = str(approved_emails)
        try:
            xero_core.find_open_port = lambda _preferred: 8765
            xero_core.create_state = lambda: "state-1"
            xero_core.create_code_verifier = lambda: "verifier-1"
            xero_core.wait_for_callback = lambda port, timeout, **_kwargs: {"state": "state-1", "code": "auth-code-1"}
            xero_core.exchange_authorization_code = fake_exchange_authorization_code
            xero_core.fetch_connections = fake_fetch_connections
            xero_core.webbrowser.open = lambda url: opened_urls.append(url) or True
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "client_id": "public-client-123456",
                    "redirect_uri": "http://localhost:8765/callback",
                    "scope": None,
                    "port": 8765,
                    "timeout": 300,
                    "print_url": False,
                    "store": str(store_path),
                },
            )()
            with contextlib.redirect_stdout(io.StringIO()):
                assert xero_core.command_auth_login(args) == 0
        finally:
            xero_core.find_open_port = original_find_open_port
            xero_core.create_state = original_create_state
            xero_core.create_code_verifier = original_create_code_verifier
            xero_core.wait_for_callback = original_wait_for_callback
            xero_core.exchange_authorization_code = original_exchange
            xero_core.fetch_connections = original_fetch_connections
            xero_core.webbrowser.open = original_webbrowser_open
            xero_core.write_json = original_write_json
            os.environ.pop("ARC_FORGE_XERO_OAUTH_PENDING_DIR", None)
            os.environ["ARC_FORGE_XERO_APPROVED_EMAILS_FILE"] = str(_TEST_APPROVED_EMAILS)

        assert len(opened_urls) == 1
        parsed = xero_core.urllib.parse.urlparse(opened_urls[0])
        query = xero_core.urllib.parse.parse_qs(parsed.query)
        assert opened_urls[0].startswith(xero_core.AUTHORIZE_URL)
        assert query["response_type"] == ["code"]
        assert query["client_id"] == ["public-client-123456"]
        assert query["redirect_uri"] == ["http://localhost:8765/callback"]
        assert query["state"] == ["state-1"]
        assert query["code_challenge_method"] == ["S256"]
        assert "offline_access" in query["scope"][0]
        assert exchanges == [
            {
                "client_id": "public-client-123456",
                    "redirect_uri": "http://localhost:8765/callback",
                "code": "auth-code-1",
                "redirect_uri": "http://localhost:8765/callback",
                "code_verifier": "verifier-1",
            }
        ]
        assert fetched_tokens == ["access-token-secret"]
        assert outputs[0]["ok"] is True
        assert outputs[0]["tenant_count"] == 1
        assert outputs[0]["active_tenant_id"] == "tenant-1"
        assert stat.S_IMODE(store_path.stat().st_mode) == 0o600
        stored = xero_core.TokenStore(store_path).load()
        assert stored["client_id"] == "public-client-123456"
        assert stored["refresh_token"] == "refresh-token-secret"
        assert stored["active_tenant_id"] == "tenant-1"
        assert stored["tenants"][0]["tenantId"] == "tenant-1"
        assert stored["expires_at"] > xero_core.utc_seconds()


def test_oauth_identity_gate_denies_unapproved_email_before_tenant_fetch() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        allowlist = Path(temp_dir) / "approved-emails.txt"
        allowlist.write_text("approved@example.test\n", encoding="utf-8")
        os.environ["ARC_FORGE_XERO_APPROVED_EMAILS_FILE"] = str(allowlist)
        try:
            id_token, jwks = signed_xero_id_token("stranger@example.test")
            install_test_xero_jwks(jwks)
            with contextlib.redirect_stdout(io.StringIO()):
                try:
                    xero_core.assert_approved_xero_identity(
                        {"id_token": id_token},
                        client_id="public-client-123456",
                    )
                except xero_core.XeroCliError as exc:
                    assert "not approved" in str(exc)
                else:
                    raise AssertionError("unapproved Xero identity was accepted")
        finally:
            os.environ["ARC_FORGE_XERO_APPROVED_EMAILS_FILE"] = str(_TEST_APPROVED_EMAILS)


def test_xero_id_token_rejects_forged_signature() -> None:
    token, jwks = signed_xero_id_token("approved@example.test")
    install_test_xero_jwks(jwks)
    token_parts = token.split(".")
    signature = bytearray(xero_core._decode_b64url(token_parts[2]))
    signature[0] ^= 1
    token_parts[2] = xero_core.b64url(bytes(signature))
    forged = ".".join(token_parts)
    try:
        xero_core.decode_xero_id_token_claims(forged, client_id="public-client-123456")
    except xero_core.XeroCliError as exc:
        assert "signature verification failed" in str(exc)
    else:
        raise AssertionError("forged Xero id_token signature was accepted")


def test_xero_id_token_rejects_unknown_key_after_rotation_refresh() -> None:
    token, _jwks = signed_xero_id_token("approved@example.test", kid="unknown-key")
    _, known_jwks = signed_xero_id_token("approved@example.test", kid="known-key")
    install_test_xero_jwks(known_jwks)
    original_http_get_json = xero_core.http_get_json
    try:
        xero_core.http_get_json = lambda url, headers: known_jwks
        try:
            xero_core.decode_xero_id_token_claims(token, client_id="public-client-123456")
        except xero_core.XeroCliError as exc:
            assert "unknown Xero signing key" in str(exc)
        else:
            raise AssertionError("unknown Xero signing key was accepted")
    finally:
        xero_core.http_get_json = original_http_get_json


def test_xero_id_token_accepts_signing_key_without_alg() -> None:
    # RFC 7517 makes a JWK's "alg" optional; the token header already pins RS256.
    token, jwks = signed_xero_id_token("approved@example.test")
    for item in jwks["keys"]:  # type: ignore[index]
        del item["alg"]
    original_http_get_json = xero_core.http_get_json
    xero_core._xero_jwks_cache = None
    try:
        xero_core.http_get_json = lambda url, headers: jwks
        claims = xero_core.decode_xero_id_token_claims(token, client_id="public-client-123456")
        assert claims["email"] == "approved@example.test"
    finally:
        xero_core.http_get_json = original_http_get_json
        xero_core._xero_jwks_cache = None


def test_xero_id_token_rejects_signed_non_xero_issuer() -> None:
    token, jwks = signed_xero_id_token("approved@example.test", issuer="https://attacker.example")
    install_test_xero_jwks(jwks)
    try:
        xero_core.decode_xero_id_token_claims(token, client_id="public-client-123456")
    except xero_core.XeroCliError as exc:
        assert "issuer was not Xero" in str(exc)
    else:
        raise AssertionError("non-Xero issuer was accepted")


def test_resolve_redirect_uri_prefers_explicit_then_env_then_https_config() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        config_path = Path(temp_dir) / "oauth-app.json"
        config_path.write_text(
            json.dumps(
                {
                    "redirect_uris": [
                        "http://localhost:8765/callback",
                        "https://gateway.example.test/xero/oauth/callback",
                    ]
                }
            ),
            encoding="utf-8",
        )
        previous_config = os.environ.get("ARC_FORGE_XERO_OAUTH_APP_CONFIG")
        previous_redirect = os.environ.get("ARC_FORGE_XERO_REDIRECT_URI")
        os.environ["ARC_FORGE_XERO_OAUTH_APP_CONFIG"] = str(config_path)
        os.environ.pop("ARC_FORGE_XERO_REDIRECT_URI", None)
        try:
            assert xero_core.resolve_redirect_uri(port=8765, explicit="https://explicit.example/xero/oauth/callback") == (
                "https://explicit.example/xero/oauth/callback"
            )
            assert xero_core.resolve_redirect_uri(port=8765) == "https://gateway.example.test/xero/oauth/callback"
            os.environ["ARC_FORGE_XERO_REDIRECT_URI"] = "https://env.example/xero/oauth/callback"
            assert xero_core.resolve_redirect_uri(port=8765) == "https://env.example/xero/oauth/callback"
            assert xero_core.redirect_uri_is_loopback("http://localhost:8765/callback") is True
            assert xero_core.redirect_uri_is_loopback("https://env.example/xero/oauth/callback") is False
        finally:
            if previous_config is None:
                os.environ.pop("ARC_FORGE_XERO_OAUTH_APP_CONFIG", None)
            else:
                os.environ["ARC_FORGE_XERO_OAUTH_APP_CONFIG"] = previous_config
            if previous_redirect is None:
                os.environ.pop("ARC_FORGE_XERO_REDIRECT_URI", None)
            else:
                os.environ["ARC_FORGE_XERO_REDIRECT_URI"] = previous_redirect


def test_token_store_redacts_and_writes_0600() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(path)
        payload = {
            "xero_user_email": "approved@example.test",
            "access_token": "access-token-secret",
            "refresh_token": "refresh-token-secret",
            "nested": {"authorization": "Bearer abcdefghijklmnop"},
            "tenant": "tenant-1",
        }
        store.save(payload)
        assert store.load()["tenant"] == "tenant-1"
        mode = stat.S_IMODE(path.stat().st_mode)
        assert mode == 0o600
        raw_text = path.read_text(encoding="utf-8")
        if xero_core.Fernet is not None:
            assert "access-token-secret" not in raw_text
            assert "refresh-token-secret" not in raw_text
            raw_payload = json.loads(raw_text)
            assert raw_payload["encrypted"] is True
            assert raw_payload["algorithm"] == xero_core.TOKEN_STORE_ENCRYPTION
            assert stat.S_IMODE(store.key_path().stat().st_mode) == 0o600
            assert store.describe()["encrypted"] is True
        redacted = xero_core.redact_payload(payload)
        assert redacted["access_token"] != payload["access_token"]
        assert redacted["refresh_token"] != payload["refresh_token"]
        assert redacted["nested"]["authorization"] != payload["nested"]["authorization"]
        assert redacted["tenant"] == "tenant-1"


def test_token_store_loads_plaintext_and_migrates_on_save() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        path = Path(temp_dir) / "tokens.json"
        path.write_text(
            json.dumps(
                {
                    "access_token": "legacy-access-token",
                    "refresh_token": "legacy-refresh-token",
                    "tenant": "tenant-1",
                }
            ),
            encoding="utf-8",
        )
        store = xero_core.TokenStore(path)
        payload = store.load()
        assert payload["access_token"] == "legacy-access-token"
        assert store.describe()["encrypted"] is False

        store.update({"active_tenant_id": "tenant-1"})
        raw_text = path.read_text(encoding="utf-8")
        assert store.load()["active_tenant_id"] == "tenant-1"
        if xero_core.Fernet is not None:
            assert "legacy-refresh-token" not in raw_text
            assert json.loads(raw_text)["encrypted"] is True


def test_token_store_writes_0600_backup_before_rotation() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(path)
        store.save(
            {
                "access_token": "access-token-old",
                "refresh_token": "refresh-token-old",
                "active_tenant_id": "tenant-1",
            }
        )
        store.save(
            {
                "access_token": "access-token-new",
                "refresh_token": "refresh-token-new",
                "active_tenant_id": "tenant-1",
            }
        )
        backup_path = store.backup_path()
        assert backup_path.exists()
        assert stat.S_IMODE(backup_path.stat().st_mode) == 0o600
        backup_text = backup_path.read_text(encoding="utf-8")
        if xero_core.Fernet is not None:
            assert "refresh-token-old" not in backup_text
            assert json.loads(backup_text)["encrypted"] is True
            current = store.load()
            assert current["refresh_token"] == "refresh-token-new"
        else:
            assert "refresh-token-old" in backup_text


def test_auth_migrate_store_cli_rewrites_plaintext_store() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store_path.write_text(
            json.dumps(
                {
                    "access_token": "legacy-access-token",
                    "refresh_token": "legacy-refresh-token",
                    "expires_at": xero_core.utc_seconds() + 600,
                    "active_tenant_id": "tenant-1",
                }
            ),
            encoding="utf-8",
        )

        result = run_cli("auth", "migrate-store", store=store_path)
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["ok"] is True
        if xero_core.Fernet is not None:
            assert payload["before_encrypted"] is False
            assert payload["after_encrypted"] is True
            assert "legacy-refresh-token" not in store_path.read_text(encoding="utf-8")


def test_auth_status_and_tenant_use_cli() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-old",
                "tenants": [
                    {
                        "tenantId": "tenant-new",
                        "tenantName": "Demo Company",
                        "tenantType": "ORGANISATION",
                    }
                ],
            }
        )

        result = run_cli("auth", "status", "--verbose", store=store_path)
        assert result.returncode == 0, result.stderr
        status = json.loads(result.stdout)
        assert status["ok"] is True
        assert status["identity_approved"] is True
        if xero_core.Fernet is not None:
            assert status["token_store_encrypted"] is True
        assert status["has_refresh_token"] is True
        assert status["stored"]["access_token"] != "access-token-secret"

        stranger_path = Path(temp_dir) / "stranger.json"
        xero_core.TokenStore(stranger_path).save({"xero_user_email": "stranger@example.test", "tenants": []})
        stranger = json.loads(run_cli("auth", "status", store=stranger_path).stdout)
        assert stranger["ok"] is True
        assert stranger["identity_approved"] is False

        result = run_cli("tenants", "use", "tenant-new", store=store_path)
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout)["active_tenant_id"] == "tenant-new"
        assert store.load()["active_tenant_id"] == "tenant-new"

        result = run_cli("tenants", "use", "tenant-missing", store=store_path)
        assert result.returncode == 1
        assert "not in the stored connection list" in result.stderr


def test_auth_token_outputs_valid_cached_token_for_local_wrapper() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "token_type": "Bearer",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        result = run_cli("auth", "token", store=store_path)
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["access_token"] == "access-token-secret"
        assert payload["token_type"] == "Bearer"
        assert payload["tenant_id"] == "tenant-1"


def test_ensure_access_token_returns_cached_token_under_store_guard_without_refresh() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "client_id": "public-client-123456",
                "redirect_uri": "http://localhost:8765/callback",
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "token_type": "Bearer",
                "expires_at": xero_core.utc_seconds() + 600,
            }
        )
        entered: list[Path] = []
        original_state_guard = xero_core.xero_operation_lock.state_guard
        original_refresh_tokens = xero_core.refresh_tokens

        @contextlib.contextmanager
        def fake_state_guard(path: Path):
            entered.append(path)
            yield

        def fail_refresh(_payload: dict[str, object], *, client_id: str | None = None) -> dict[str, object]:
            raise AssertionError("cached access token should not refresh")

        try:
            xero_core.xero_operation_lock.state_guard = fake_state_guard
            xero_core.refresh_tokens = fail_refresh
            payload = xero_core.ensure_access_token(store)
        finally:
            xero_core.xero_operation_lock.state_guard = original_state_guard
            xero_core.refresh_tokens = original_refresh_tokens

        assert payload["access_token"] == "access-token-secret"
        assert entered == [store_path]


def test_ensure_access_token_refreshes_expired_token_under_store_guard() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "client_id": "public-client-123456",
                "redirect_uri": "http://localhost:8765/callback",
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-old",
                "refresh_token": "refresh-token-old",
                "token_type": "Bearer",
                "expires_at": xero_core.utc_seconds() - 10,
            }
        )
        events: list[str] = []
        original_state_guard = xero_core.xero_operation_lock.state_guard
        original_refresh_tokens = xero_core.refresh_tokens

        @contextlib.contextmanager
        def fake_state_guard(path: Path):
            assert path == store_path
            events.append("enter-guard")
            try:
                yield
            finally:
                events.append("exit-guard")

        def fake_refresh_tokens(payload: dict[str, object], *, client_id: str | None = None) -> dict[str, object]:
            events.append(f"refresh:{payload.get('refresh_token')}")
            return {
                "access_token": "access-token-new",
                "refresh_token": "refresh-token-new",
                "token_type": "Bearer",
                "expires_in": 1800,
            }

        try:
            xero_core.xero_operation_lock.state_guard = fake_state_guard
            xero_core.refresh_tokens = fake_refresh_tokens
            payload = xero_core.ensure_access_token(store)
        finally:
            xero_core.xero_operation_lock.state_guard = original_state_guard
            xero_core.refresh_tokens = original_refresh_tokens

        assert events == ["enter-guard", "refresh:refresh-token-old", "exit-guard"]
        assert payload["access_token"] == "access-token-new"
        stored = store.load()
        assert stored["refresh_token"] == "refresh-token-new"
        assert stored["expires_at"] > xero_core.utc_seconds()


def test_refresh_id_token_is_verified_before_persistence() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "client_id": "public-client-123456",
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-old",
                "refresh_token": "refresh-token-old",
                "expires_at": xero_core.utc_seconds() - 10,
            }
        )
        id_token, jwks = signed_xero_id_token("approved@example.test")
        install_test_xero_jwks(jwks)
        token_parts = id_token.split(".")
        signature = bytearray(xero_core._decode_b64url(token_parts[2]))
        signature[0] ^= 1
        token_parts[2] = xero_core.b64url(bytes(signature))
        forged = ".".join(token_parts)
        original_refresh_tokens = xero_core.refresh_tokens
        try:
            xero_core.refresh_tokens = lambda payload, *, client_id=None: {
                "access_token": "access-token-forged",
                "refresh_token": "refresh-token-forged",
                "id_token": forged,
                "expires_in": 1800,
            }
            try:
                xero_core.ensure_access_token(store)
            except xero_core.XeroCliError as exc:
                assert "signature verification failed" in str(exc)
            else:
                raise AssertionError("forged refresh id_token was persisted")
        finally:
            xero_core.refresh_tokens = original_refresh_tokens
        assert store.load()["access_token"] == "access-token-old"
        assert store.load()["refresh_token"] == "refresh-token-old"


def test_auth_token_refreshes_expired_token_and_persists_rotation() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "client_id": "client-id",
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-old",
                "refresh_token": "refresh-token-old",
                "token_type": "Bearer",
                "expires_at": 1,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )
        original_refresh_tokens = xero_core.refresh_tokens
        original_write_json = xero_core.write_json
        outputs: list[dict[str, object]] = []
        calls: list[dict[str, object]] = []

        def fake_refresh_tokens(payload: dict[str, object], *, client_id: str | None = None) -> dict[str, object]:
            calls.append({"payload": dict(payload), "client_id": client_id})
            return {
                "access_token": "access-token-new",
                "refresh_token": "refresh-token-new",
                "token_type": "Bearer",
                "expires_in": 1800,
            }

        try:
            xero_core.refresh_tokens = fake_refresh_tokens
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type("Args", (), {"store": str(store_path), "tenant_id": None})()
            assert xero_core.command_auth_token(args) == 0
        finally:
            xero_core.refresh_tokens = original_refresh_tokens
            xero_core.write_json = original_write_json

        assert calls[0]["payload"]["refresh_token"] == "refresh-token-old"
        assert outputs[0]["access_token"] == "access-token-new"
        assert outputs[0]["tenant_id"] == "tenant-1"
        stored = store.load()
        assert stored["access_token"] == "access-token-new"
        assert stored["refresh_token"] == "refresh-token-new"
        assert stored["expires_at"] > xero_core.utc_seconds()
        assert store.backup_path().exists()
        backup_text = store.backup_path().read_text(encoding="utf-8")
        if xero_core.Fernet is not None:
            assert "refresh-token-old" not in backup_text
            assert json.loads(backup_text)["encrypted"] is True
        else:
            assert "refresh-token-old" in backup_text


def test_auth_app_config_reports_public_pkce_requirements_without_secrets() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        result = run_cli("auth", "app-config", "--client-id", "client-1234567890", "--port", "8766", store=store_path)
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["ok"] is True
        assert payload["user_developer_credentials_required"] is False
        assert payload["xero_app"]["client_secret_required"] is False
        assert payload["xero_app"]["client_id_configured"] is True
        assert payload["xero_app"]["client_id"] == "client-1234567890"
        assert payload["xero_app"]["redirect_uris"] == ["http://localhost:8766/callback"]
        assert payload["app_owner"] == "customer"
        assert "shared_callback" not in payload
        assert "offline_access" in payload["xero_app"]["scopes"]
        assert "accounting.invoices" in payload["xero_app"]["scopes"]
        assert "client-1234567890" in result.stdout
        assert "client_secret" not in json.dumps(payload["xero_app"]).lower() or payload["xero_app"]["client_secret_required"] is False


def test_auth_app_config_strict_fails_without_client_id() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        env = {**os.environ, "XERO_TOKEN_STORE": str(Path(temp_dir) / "tokens.json")}
        env["ARC_FORGE_XERO_OAUTH_APP_CONFIG"] = str(Path(temp_dir) / "missing-oauth-app.json")
        for key in ("ARC_FORGE_XERO_CLIENT_ID", "XERO_OAUTH_CLIENT_ID", "XERO_CLIENT_ID", "XERO_OAUTH_APP_CONFIG"):
            env.pop(key, None)
        result = subprocess.run(
            [str(CLI), "auth", "app-config", "--strict"],
            cwd=ROOT,
            env=env,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        assert result.returncode == 1
        payload = json.loads(result.stdout)
        assert payload["ok"] is False
        assert payload["xero_app"]["client_id_configured"] is False
        assert "ARC_FORGE_XERO_CLIENT_ID" in payload["environment"]["required_for_login"][0]


def test_auth_app_config_can_use_public_oauth_config_file() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        config_path = Path(temp_dir) / "oauth-app.json"
        config_path.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "provider": "xero",
                    "client_id": "public-client-123456",
                    "redirect_uri": "http://localhost:8765/callback",
                    "client_secret_required": False,
                }
            ),
            encoding="utf-8",
        )
        env = {**os.environ, "XERO_TOKEN_STORE": str(Path(temp_dir) / "tokens.json"), "ARC_FORGE_XERO_OAUTH_APP_CONFIG": str(config_path)}
        for key in ("ARC_FORGE_XERO_CLIENT_ID", "XERO_OAUTH_CLIENT_ID", "XERO_CLIENT_ID", "XERO_OAUTH_APP_CONFIG"):
            env.pop(key, None)
        env["ARC_FORGE_XERO_OAUTH_APP_CONFIG"] = str(config_path)
        result = subprocess.run(
            [str(CLI), "auth", "app-config", "--strict"],
            cwd=ROOT,
            env=env,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["ok"] is True
        assert payload["xero_app"]["client_id_configured"] is True
        assert payload["xero_app"]["client_id_source"] == f"config:{config_path}"
        assert payload["environment"]["required_for_login"] == []


def test_auth_configure_app_writes_private_public_oauth_config() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        config_path = Path(temp_dir) / "oauth-app.json"
        result = run_cli(
            "auth",
            "configure-app",
            "--client-id",
            "public-client-123456",
            "--path",
            str(config_path),
            store=Path(temp_dir) / "tokens.json",
        )
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["ok"] is True
        assert payload["mode"] == "xero-oauth-app-config-write"
        assert payload["client_id"] == "publ...3456"
        assert payload["path"] == str(config_path)
        assert config_path.exists()
        assert stat.S_IMODE(config_path.stat().st_mode) == 0o600
        stored = json.loads(config_path.read_text(encoding="utf-8"))
        assert stored["provider"] == "xero"
        assert stored["app_owner"] == "customer"
        assert stored["client_id"] == "public-client-123456"
        assert stored["client_secret_required"] is False
        assert stored["redirect_uris"] == ["http://localhost:8765/callback"]



def test_auth_configure_app_stores_gateway_redirect_for_login() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        config_path = Path(temp_dir) / "oauth-app.json"
        gateway_callback = "https://gateway.example.test/xero/oauth/callback"
        result = run_cli(
            "auth",
            "configure-app",
            "--client-id",
            "public-client-123456",
            "--path",
            str(config_path),
            "--redirect-uri",
            gateway_callback,
            store=Path(temp_dir) / "tokens.json",
        )
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout)["redirect_uris"] == ["http://localhost:8765/callback", gateway_callback]
        stored = json.loads(config_path.read_text(encoding="utf-8"))
        assert stored["redirect_uris"] == ["http://localhost:8765/callback", gateway_callback]
        refused = run_cli(
            "auth",
            "configure-app",
            "--client-id",
            "public-client-123456",
            "--path",
            str(config_path),
            "--redirect-uri",
            "http://gateway.example.test/xero/oauth/callback",
            store=Path(temp_dir) / "tokens.json",
        )
        assert refused.returncode != 0
        assert json.loads(config_path.read_text(encoding="utf-8"))["redirect_uris"][1] == gateway_callback

def test_plugin_installer_dry_run_lists_core_no_login_steps() -> None:
    result = subprocess.run(
        [str(INSTALLER), "--target", "codex", "--dry-run", "--client-id", "public-client-123456"],
        cwd=ROOT,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert "Planned local setup:" in result.stdout
    assert "xero auth configure-app --client-id <redacted>" in result.stdout
    assert "xero auth login" in result.stdout
    assert "xero-mcp-local print-config --harness codex" in result.stdout
    assert "extensions/xero/connector/scripts/validate-xero" in result.stdout
    assert "retrieve MFA" not in result.stdout


def test_plugin_installer_rejects_package_client_id() -> None:
    result = subprocess.run(
        [str(INSTALLER), "--target", "codex", "--dry-run", "--client-id", "public-client-123456", "--package-client-id"],
        cwd=ROOT,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    assert result.returncode == 1
    assert "unknown argument: --package-client-id" in result.stderr


def test_plugin_installer_client_id_only_writes_private_public_oauth_config() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        env = {**os.environ, "HOME": temp_dir}
        result = subprocess.run(
            [
                str(INSTALLER),
                "--target",
                "generic",
                "--client-id",
                "public-client-123456",
                "--client-id-only",
            ],
            cwd=ROOT,
            env=env,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        path = Path(temp_dir) / ".config" / "arc-forge-tools" / "xero" / "oauth-app.json"
        assert path.exists()
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        payload = json.loads(path.read_text(encoding="utf-8"))
        assert payload["provider"] == "xero"
        assert payload["client_id"] == "public-client-123456"
        assert payload["client_secret_required"] is False
        assert payload["redirect_uris"] == ["http://localhost:8765/callback"]


def test_validate_xero_release_readiness_refuses_bundled_oauth_app() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        original_path = xero_validate.PLUGIN_OAUTH_APP
        package_path = Path(temp_dir) / "oauth-app.json"
        try:
            xero_validate.PLUGIN_OAUTH_APP = package_path
            release = xero_validate.build_release_readiness(release=True)
            assert release["release"] is True
            assert release["ok"] is True
            assert release["next_steps"] == []

            package_path.write_text(json.dumps({"provider": "xero", "client_id": "public-client-123456"}), encoding="utf-8")
            release = xero_validate.build_release_readiness(release=True)
            assert release["ok"] is False
            assert release["packaged_oauth_app"]["exists"] is True
            assert "public-client-123456" not in json.dumps(release)
        finally:
            xero_validate.PLUGIN_OAUTH_APP = original_path


def test_rate_status_reports_missing_or_existing_snapshot() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "rate.json"
        result = run_cli("rate", "status", "--rate-store", str(store_path), store=Path(temp_dir) / "tokens.json")
        assert result.returncode == 0, result.stderr
        missing = json.loads(result.stdout)
        assert missing["ok"] is False
        assert missing["rate_limit_store"] == str(store_path)

        store_path.write_text(
            json.dumps(
                {
                    "source": "xero-mcp-local",
                    "operation": "accountingApi.getInvoices",
                    "in_flight": 1,
                    "limits": {"max_concurrent": 4, "max_per_minute": 55},
                }
            ),
            encoding="utf-8",
        )
        result = run_cli("rate", "status", "--rate-store", str(store_path), store=Path(temp_dir) / "tokens.json")
        assert result.returncode == 0, result.stderr
        status = json.loads(result.stdout)
        assert status["ok"] is True
        assert status["operation"] == "accountingApi.getInvoices"
        assert status["limits"]["max_per_minute"] == 55


def test_rate_unblock_day_limit_writes_explicit_override() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        unblock_path = Path(temp_dir) / "unblock.json"
        result = run_cli(
            "rate",
            "unblock-day-limit",
            "--holder",
            "operator",
            "--reason",
            "approved-live-smoke",
            "--day-key",
            "2026-06-06",
            "--unblock-store",
            str(unblock_path),
            store=Path(temp_dir) / "tokens.json",
        )
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["allow_day_limit_bypass"] is True
        assert payload["day_key"] == "2026-06-06"
        assert payload["unblock_store"] == str(unblock_path)
        raw = json.loads(unblock_path.read_text(encoding="utf-8"))
        assert raw["holder"] == "operator"
        assert stat.S_IMODE(unblock_path.stat().st_mode) == 0o600


def test_cli_rate_governor_records_accounting_api_calls() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        rate_path = Path(temp_dir) / "cli-rate.json"
        shared_rate_path = Path(temp_dir) / "shared-rate.json"
        original_urlopen = xero_core.urllib.request.urlopen

        class FakeResponse:
            status = 200
            headers = {
                "x-minlimit-remaining": "54",
                "x-daylimit-remaining": "4999",
            }

            def __enter__(self) -> "FakeResponse":
                return self

            def __exit__(self, *_args: object) -> None:
                return None

            def read(self) -> bytes:
                return b'{"Accounts":[]}'

        try:
            with temporary_env(
                ARC_FORGE_XERO_CLI_RATE_LIMIT_STORE=str(rate_path),
                ARC_FORGE_XERO_SHARED_RATE_LIMIT_STORE=str(shared_rate_path),
            ):
                xero_core.urllib.request.urlopen = lambda request, timeout=30: FakeResponse()
                payload = xero_core.http_get_json(
                    f"{xero_core.ACCOUNTING_API_BASE}/Accounts",
                    {"Authorization": "Bearer token", "xero-tenant-id": "tenant-cli"},
                )
        finally:
            xero_core.urllib.request.urlopen = original_urlopen

        assert payload["Accounts"] == []
        state = json.loads(rate_path.read_text(encoding="utf-8"))
        assert state["source"] == "xero-cli"
        tenant = state["tenants"]["tenant-cli"]
        assert tenant["day_count"] == 1
        assert len(tenant["minute_window"]) == 1
        assert tenant["last_observed"]["x-minlimit-remaining"] == 54
        shared_state = json.loads(shared_rate_path.read_text(encoding="utf-8"))
        assert shared_state["source"] == "xero-mcp-local-shared"
        shared_tenant = shared_state["tenants"]["tenant-cli"]
        assert shared_tenant["day_count"] == 1
        assert len(shared_tenant["minute_window"]) == 1
        assert shared_tenant["last_observed"]["x-minlimit-remaining"] == 54
        assert shared_state["last_operation"]["source"] == "xero-cli"


def test_cli_rate_governor_ignores_non_accounting_api_calls() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        rate_path = Path(temp_dir) / "cli-rate.json"
        shared_rate_path = Path(temp_dir) / "shared-rate.json"
        original_urlopen = xero_core.urllib.request.urlopen

        class FakeResponse:
            status = 200
            headers: dict[str, str] = {}

            def __enter__(self) -> "FakeResponse":
                return self

            def __exit__(self, *_args: object) -> None:
                return None

            def read(self) -> bytes:
                return b'{"access_token":"secret-access-token"}'

        try:
            with temporary_env(
                ARC_FORGE_XERO_CLI_RATE_LIMIT_STORE=str(rate_path),
                ARC_FORGE_XERO_SHARED_RATE_LIMIT_STORE=str(shared_rate_path),
            ):
                xero_core.urllib.request.urlopen = lambda request, timeout=30: FakeResponse()
                payload = xero_core.http_post_form(
                    xero_core.TOKEN_URL,
                    {"grant_type": "refresh_token", "refresh_token": "refresh-token-secret", "client_id": "client-id"},
                )
        finally:
            xero_core.urllib.request.urlopen = original_urlopen

        assert payload["access_token"] == "secret-access-token"
        assert not rate_path.exists()
        assert not shared_rate_path.exists()


def test_cli_rate_governor_blocks_tenant_minute_exhaustion() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        rate_path = Path(temp_dir) / "cli-rate.json"
        shared_rate_path = Path(temp_dir) / "shared-rate.json"
        now = xero_core.utc_seconds()
        now_ms = int(time.time() * 1000)
        xero_core.save_cli_rate_state(
            rate_path,
            {
                "schema_version": 1,
                "source": "xero-cli",
                "tenants": {
                    "tenant-cli": {
                        "tenant_id": "tenant-cli",
                        "day_key": xero_core.current_day_key(),
                        "day_count": 1,
                        "minute_window": [now] * xero_core.CLI_RATE_LIMITS["max_per_minute"],
                        "circuit_open": False,
                        "last_observed": None,
                    }
                },
                "app_minute_window": [],
            },
        )
        xero_core.save_shared_rate_state(
            shared_rate_path,
            {
                "schema_version": 1,
                "source": "xero-mcp-local-shared",
                "tenants": {
                    "tenant-cli": {
                        "tenant_id": "tenant-cli",
                        "day_key": xero_core.current_day_key(),
                        "day_count": 1,
                        "minute_window": [now_ms] * xero_core.CLI_RATE_LIMITS["max_per_minute"],
                        "circuit_open": False,
                    }
                },
                "app_minute_window": [],
            },
        )
        request = xero_core.urllib.request.Request(
            f"{xero_core.ACCOUNTING_API_BASE}/Accounts",
            headers={"xero-tenant-id": "tenant-cli"},
            method="GET",
        )
        with temporary_env(
            ARC_FORGE_XERO_CLI_RATE_LIMIT_STORE=str(rate_path),
            ARC_FORGE_XERO_SHARED_RATE_LIMIT_STORE=str(shared_rate_path),
        ):
            try:
                xero_core.acquire_cli_rate_slot(request)
            except xero_core.XeroCliError as exc:
                assert "minute budget is exhausted" in str(exc)
            else:
                raise AssertionError("tenant minute exhaustion should block the request")

        state = json.loads(rate_path.read_text(encoding="utf-8"))
        tenant = state["tenants"]["tenant-cli"]
        assert tenant["day_count"] == 1
        assert len(tenant["minute_window"]) == xero_core.CLI_RATE_LIMITS["max_per_minute"]
        shared_state = json.loads(shared_rate_path.read_text(encoding="utf-8"))
        assert shared_state["tenants"]["tenant-cli"]["day_count"] == 1


def test_cli_rate_governor_blocks_app_minute_exhaustion() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        rate_path = Path(temp_dir) / "cli-rate.json"
        shared_rate_path = Path(temp_dir) / "shared-rate.json"
        now = xero_core.utc_seconds()
        now_ms = int(time.time() * 1000)
        xero_core.save_cli_rate_state(
            rate_path,
            {
                "schema_version": 1,
                "source": "xero-cli",
                "tenants": {},
                "app_minute_window": [now] * xero_core.CLI_RATE_LIMITS["app_minute_limit"],
            },
        )
        xero_core.save_shared_rate_state(
            shared_rate_path,
            {
                "schema_version": 1,
                "source": "xero-mcp-local-shared",
                "tenants": {},
                "app_minute_window": [now_ms] * xero_core.CLI_RATE_LIMITS["app_minute_limit"],
            },
        )
        request = xero_core.urllib.request.Request(
            f"{xero_core.ACCOUNTING_API_BASE}/Accounts",
            headers={"xero-tenant-id": "tenant-cli"},
            method="GET",
        )
        with temporary_env(
            ARC_FORGE_XERO_CLI_RATE_LIMIT_STORE=str(rate_path),
            ARC_FORGE_XERO_SHARED_RATE_LIMIT_STORE=str(shared_rate_path),
        ):
            try:
                xero_core.acquire_cli_rate_slot(request)
            except xero_core.XeroCliError as exc:
                assert "app-wide minute budget is exhausted" in str(exc)
            else:
                raise AssertionError("app-wide minute exhaustion should block the request")

        state = json.loads(rate_path.read_text(encoding="utf-8"))
        assert len(state["app_minute_window"]) == xero_core.CLI_RATE_LIMITS["app_minute_limit"]
        assert "tenant-cli" not in state["tenants"]
        shared_state = json.loads(shared_rate_path.read_text(encoding="utf-8"))
        assert len(shared_state["app_minute_window"]) == xero_core.CLI_RATE_LIMITS["app_minute_limit"]


def test_cli_rate_governor_opens_circuit_on_xero_daylimit_pressure() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        rate_path = Path(temp_dir) / "cli-rate.json"
        shared_rate_path = Path(temp_dir) / "shared-rate.json"
        original_urlopen = xero_core.urllib.request.urlopen

        class FakeResponse:
            status = 200
            headers = {
                "x-rate-limit-problem": "DayLimit",
                "x-daylimit-remaining": "0",
            }

            def __enter__(self) -> "FakeResponse":
                return self

            def __exit__(self, *_args: object) -> None:
                return None

            def read(self) -> bytes:
                return b'{"Accounts":[]}'

        try:
            with temporary_env(
                ARC_FORGE_XERO_CLI_RATE_LIMIT_STORE=str(rate_path),
                ARC_FORGE_XERO_SHARED_RATE_LIMIT_STORE=str(shared_rate_path),
            ):
                xero_core.urllib.request.urlopen = lambda request, timeout=30: FakeResponse()
                xero_core.http_get_json(
                    f"{xero_core.ACCOUNTING_API_BASE}/Accounts",
                    {"Authorization": "Bearer token", "xero-tenant-id": "tenant-cli"},
                )
                try:
                    xero_core.http_get_json(
                        f"{xero_core.ACCOUNTING_API_BASE}/Accounts",
                        {"Authorization": "Bearer token", "xero-tenant-id": "tenant-cli"},
                    )
                except xero_core.XeroCliError as exc:
                    assert "day-limit circuit is open" in str(exc)
                else:
                    raise AssertionError("second request should be blocked by shared day-limit circuit")
        finally:
            xero_core.urllib.request.urlopen = original_urlopen

        state = json.loads(rate_path.read_text(encoding="utf-8"))
        tenant = state["tenants"]["tenant-cli"]
        assert tenant["circuit_open"] is True
        assert tenant["day_count"] == xero_core.CLI_RATE_LIMITS["day_limit"]
        shared_state = json.loads(shared_rate_path.read_text(encoding="utf-8"))
        shared_tenant = shared_state["tenants"]["tenant-cli"]
        assert shared_tenant["circuit_open"] is True
        assert shared_tenant["day_count"] == xero_core.CLI_RATE_LIMITS["day_limit"]


def test_is_xero_api_url_accounting_returns_true() -> None:
    """is_xero_api_url returns True for accounting API URLs (existing behaviour)."""
    assert xero_core.is_xero_api_url(f"{xero_core.ACCOUNTING_API_BASE}/Accounts") is True
    assert xero_core.is_xero_api_url(f"{xero_core.ACCOUNTING_API_BASE}/Invoices?where=foo") is True


def test_is_xero_api_url_payroll_returns_true() -> None:
    """is_xero_api_url returns True for AU Payroll API URLs."""
    assert xero_core.is_xero_api_url(f"{xero_core.PAYROLL_API_BASE}/PayRuns") is True
    assert xero_core.is_xero_api_url(f"{xero_core.PAYROLL_API_BASE}/Payslips/some-id") is True
    assert xero_core.is_xero_api_url(f"{xero_core.PAYROLL_API_BASE}/Employees/emp-1/PayTemplate") is True


def test_is_xero_api_url_unrelated_returns_false() -> None:
    """is_xero_api_url returns False for unrelated URLs."""
    assert xero_core.is_xero_api_url("https://identity.xero.com/connect/token") is False
    assert xero_core.is_xero_api_url("https://api.xero.com/connections") is False
    assert xero_core.is_xero_api_url("https://example.com/api/v1/foo") is False


def test_is_accounting_api_url_still_works_for_accounting() -> None:
    """is_accounting_api_url still returns True for accounting URLs (no regression)."""
    assert xero_core.is_accounting_api_url(f"{xero_core.ACCOUNTING_API_BASE}/Accounts") is True


def test_is_accounting_api_url_returns_false_for_payroll() -> None:
    """is_accounting_api_url must NOT match payroll URLs (they are separate)."""
    assert xero_core.is_accounting_api_url(f"{xero_core.PAYROLL_API_BASE}/PayRuns") is False


def test_payroll_api_base_constant_is_correct() -> None:
    """PAYROLL_API_BASE must be the Xero AU Payroll v1.0 base URL."""
    assert xero_core.PAYROLL_API_BASE == "https://api.xero.com/payroll.xro/1.0"


def test_rate_status_redacts_included_cli_rate_state() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        rate_path = base / "rate.json"
        cli_rate_path = base / "cli-rate.json"
        shared_rate_path = base / "shared-rate.json"
        rate_path.write_text(
            json.dumps(
                {
                    "source": "xero-mcp-local",
                    "operation": "accountingApi.getAccounts",
                    "in_flight": 0,
                }
            ),
            encoding="utf-8",
        )
        xero_core.save_cli_rate_state(
            cli_rate_path,
            {
                "schema_version": 1,
                "source": "xero-cli",
                "tenants": {
                    "tenant-cli": {
                        "tenant_id": "tenant-cli",
                        "minute_window": [],
                        "day_count": 1,
                        "last_observed": {
                            "authorization": "Bearer secret-access-token",
                            "refresh_token": "secret-refresh-token",
                        },
                    }
                },
                "app_minute_window": [],
            },
        )
        xero_core.save_shared_rate_state(
            shared_rate_path,
            {
                "schema_version": 1,
                "source": "xero-mcp-local-shared",
                "tenants": {
                    "tenant-cli": {
                        "tenant_id": "tenant-cli",
                        "minute_window": [],
                        "day_count": 1,
                        "last_observed": {
                            "authorization": "Bearer secret-access-token",
                        },
                    }
                },
                "app_minute_window": [],
            },
        )

        result = run_cli(
            "rate",
            "status",
            "--rate-store",
            str(rate_path),
            "--include-cli",
            "--cli-rate-store",
            str(cli_rate_path),
            "--shared-rate-store",
            str(shared_rate_path),
            store=base / "tokens.json",
        )
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        observed = payload["cli_rate_limit"]["tenants"]["tenant-cli"]["last_observed"]
        shared_observed = payload["shared_rate_limit"]["tenants"]["tenant-cli"]["last_observed"]
        assert observed["authorization"] != "Bearer secret-access-token"
        assert observed["refresh_token"] != "secret-refresh-token"
        assert shared_observed["authorization"] != "Bearer secret-access-token"
        assert "secret-access-token" not in result.stdout
        assert "secret-refresh-token" not in result.stdout


def test_doctor_reports_ready_local_state_without_network() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        rules_path = base / "rules.json"
        rate_path = base / "rate.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "client_id": "client-id",
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1", "tenantName": "Demo"}],
            }
        )
        xero_finance_rules.write_json_file(rules_path, xero_finance_rules.default_rules_template())
        rate_path.write_text(json.dumps({"ok": True, "source": "test"}), encoding="utf-8")

        original_command_path = xero_core.command_path
        try:
            xero_core.command_path = lambda name: f"/usr/bin/{name}"
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "rules": str(rules_path),
                    "rate_store": str(rate_path),
                    "client_id": "client-id",
                    "strict": False,
                },
            )()
            report = xero_core.build_doctor_report(args)
        finally:
            xero_core.command_path = original_command_path

        assert report["base_ok"] is True
        if xero_core.Fernet is not None:
            assert report["ok"] is True
            assert report["auth_ok"] is True
        checks = {item["name"]: item for item in report["checks"]}
        assert checks["plugin_manifest"]["ok"] is True
        assert checks["mcp_wrapper"]["ok"] is True
        assert checks["finance_rules"]["ok"] is True
        assert checks["active_tenant"]["message"] == "tenant-1"


def test_doctor_strict_blocks_missing_auth_state() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        result = run_cli("doctor", "--strict", "--client-id", "client-id", store=store_path)
        assert result.returncode == 1
        payload = json.loads(result.stdout)
        assert payload["auth_ok"] is False
        assert payload["ok"] is False
        assert any(item["name"] == "token_store" and item["ok"] is False for item in payload["checks"])
        assert any("xero auth login" in step for step in payload["next_steps"])


def test_finance_rules_init_validate_parse_and_map_cli() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        rules_path = Path(temp_dir) / "rules.json"
        token_path = Path(temp_dir) / "tokens.json"

        result = run_cli("rules", "init", "--rules", str(rules_path), store=token_path)
        assert result.returncode == 0, result.stderr
        assert rules_path.exists()

        payload = json.loads(rules_path.read_text(encoding="utf-8"))
        payload["mappings"]["contact"].append(
            {
                "name": "example-contact",
                "aliases": ["Example Customer"],
                "target": {"name": "Example Customer Pty Ltd"},
            }
        )
        xero_finance_rules.write_json_file(rules_path, payload)

        result = run_cli("rules", "validate", "--rules", str(rules_path), store=token_path)
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout)["ok"] is True

        result = run_cli("rules", "parse-name", "INV-1001 Example", "--rules", str(rules_path), store=token_path)
        assert result.returncode == 0, result.stderr
        parsed = json.loads(result.stdout)
        assert parsed["matched"] is True
        assert parsed["fields"]["number"] == "1001"

        result = run_cli("rules", "map", "contact", "example customer", "--rules", str(rules_path), store=token_path)
        assert result.returncode == 0, result.stderr
        mapped = json.loads(result.stdout)
        assert mapped["matched"] is True
        assert mapped["target"]["name"] == "Example Customer Pty Ltd"


def test_finance_rules_template_includes_generic_bookkeeping_conventions() -> None:
    rules = xero_finance_rules.default_rules_template()
    result = xero_finance_rules.validate_rules(rules)
    assert result.ok is True
    conventions = rules["conventions"]
    assert conventions["document_defaults"]["invoice_status"] == "DRAFT"
    assert "non_draft_document_status" in conventions["review_required"]
    assert "unmapped_contact" in conventions["review_required"]
    assert conventions["evidence"]["history_note_on_apply"] is True
    assert conventions["reconciliation"]["browser_review_required"] is True


def test_finance_rules_upsert_mapping_cli_creates_and_updates() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        rules_path = Path(temp_dir) / "rules.json"
        token_path = Path(temp_dir) / "tokens.json"

        result = run_cli("rules", "init", "--rules", str(rules_path), store=token_path)
        assert result.returncode == 0, result.stderr

        result = run_cli(
            "rules",
            "upsert-mapping",
            "contact",
            "--name",
            "example-contact",
            "--alias",
            "Example Customer",
            "--target-json",
            '{"name":"Example Customer Pty Ltd"}',
            "--rules",
            str(rules_path),
            store=token_path,
        )
        assert result.returncode == 0, result.stderr
        created = json.loads(result.stdout)
        assert created["mode"] == "created"
        assert created["mapping"]["target"]["name"] == "Example Customer Pty Ltd"

        result = run_cli("rules", "map", "contact", "example customer", "--rules", str(rules_path), store=token_path)
        assert result.returncode == 0, result.stderr
        mapped = json.loads(result.stdout)
        assert mapped["matched"] is True
        assert mapped["target"]["name"] == "Example Customer Pty Ltd"

        result = run_cli(
            "rules",
            "upsert-mapping",
            "contact",
            "--name",
            "example-contact",
            "--alias",
            "Example Co",
            "--target-json",
            '{"name":"Example Customer Group"}',
            "--source",
            "operator-review",
            "--rules",
            str(rules_path),
            store=token_path,
        )
        assert result.returncode == 0, result.stderr
        updated = json.loads(result.stdout)
        assert updated["mode"] == "updated"
        assert updated["mapping"]["target"]["name"] == "Example Customer Group"
        assert updated["mapping"]["source"] == "operator-review"
        assert updated["mapping"]["aliases"] == ["Example Customer", "Example Co"]

        rules = json.loads(rules_path.read_text(encoding="utf-8"))
        assert len(rules["mappings"]["contact"]) == 1


def test_audit_dry_run_applies_generic_convention_review_rules() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        rules_path = base / "rules.json"
        snapshot_dir = base / "snapshots"
        candidates_path = base / "candidates.json"
        token_path = base / "tokens.json"
        rules = xero_finance_rules.default_rules_template()
        xero_finance_rules.write_json_file(rules_path, rules)
        xero_finance_rules.write_json_file(
            candidates_path,
            [
                {
                    "type": "invoice",
                    "status": "AUTHORISED",
                    "total": -22.0,
                }
            ],
        )

        result = run_cli(
            "audit",
            "dry-run",
            "--rules",
            str(rules_path),
            "--snapshots",
            str(snapshot_dir),
            "--candidates",
            str(candidates_path),
            store=token_path,
        )
        assert result.returncode == 0, result.stderr
        report = json.loads(result.stdout)
        candidate = report["candidates"][0]
        assert candidate["status"] == "review"
        rules_seen = {issue.get("rule") for issue in candidate["issues"]}
        assert "missing_reference" in rules_seen
        assert "negative_total" in rules_seen
        assert "non_draft_document_status" in rules_seen
        status_issue = next(issue for issue in candidate["issues"] if issue.get("rule") == "non_draft_document_status")
        assert status_issue["expected_status"] == "DRAFT"
        assert report["summary"]["review"] == 1


def test_audit_dry_run_detects_duplicates_and_missing_mappings() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        rules_path = base / "rules.json"
        snapshot_dir = base / "snapshots"
        candidates_path = base / "candidates.json"
        token_path = base / "tokens.json"

        rules = xero_finance_rules.default_rules_template()
        rules["mappings"]["contact"].append(
            {
                "name": "existing-contact",
                "aliases": ["Existing Customer"],
                "target": {"name": "Existing Customer"},
            }
        )
        xero_finance_rules.write_json_file(rules_path, rules)
        xero_finance_rules.write_json_file(
            snapshot_dir / "invoices.json",
            [
                {
                    "InvoiceID": "invoice-1",
                    "Reference": "INV-1001",
                    "Contact": {"Name": "Existing Customer"},
                    "Total": 110.0,
                }
            ],
        )
        xero_finance_rules.write_json_file(
            candidates_path,
            [
                {
                    "type": "invoice",
                    "reference": "INV-1001",
                    "contactName": "Existing Customer",
                    "total": 110.0,
                },
                {
                    "type": "invoice",
                    "reference": "INV-1002",
                    "contactName": "New Customer",
                    "accountCode": "Consulting Revenue",
                    "taxType": "GST on Income",
                    "total": 220.0,
                },
            ],
        )

        result = run_cli(
            "audit",
            "dry-run",
            "--rules",
            str(rules_path),
            "--snapshots",
            str(snapshot_dir),
            "--candidates",
            str(candidates_path),
            store=token_path,
        )
        assert result.returncode == 0, result.stderr
        report = json.loads(result.stdout)
        assert report["summary"]["candidate_count"] == 2
        assert report["summary"]["blocked_duplicate"] == 1
        assert report["summary"]["review"] == 1
        assert report["candidates"][0]["status"] == "blocked_duplicate"
        assert report["candidates"][0]["duplicate_matches"][0]["id"] == "invoice-1"
        assert report["candidates"][1]["status"] == "review"
        assert report["candidates"][1]["issues"][0]["missing_mappings"][0]["kind"] == "contact"
        suggestions = {(item["kind"], item["source"]): item for item in report["mapping_suggestions"]}
        assert ("contact", "New Customer") in suggestions
        assert ("account", "Consulting Revenue") in suggestions
        assert ("tax", "GST on Income") in suggestions
        contact_suggestion = suggestions[("contact", "New Customer")]
        assert contact_suggestion["requires_review"] is True
        assert contact_suggestion["candidate_indexes"] == [1]
        assert contact_suggestion["target_template"] == {"name": "<reviewed Xero contact name>"}
        assert contact_suggestion["upsert_command"][:5] == [
            "extensions/xero/connector/cli/xero",
            "rules",
            "upsert-mapping",
            "contact",
            "--name",
        ]
        assert contact_suggestion["id"] in report["candidates"][1]["mapping_suggestion_refs"]


def test_audit_dry_run_reports_ambiguous_duplicates_and_ignores_non_exact_matches() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        rules_path = base / "rules.json"
        snapshot_dir = base / "snapshots"
        candidates_path = base / "candidates.json"
        token_path = base / "tokens.json"
        rules = xero_finance_rules.default_rules_template()
        rules["mappings"]["contact"].append(
            {
                "name": "existing-contact",
                "aliases": ["Existing Customer"],
                "target": {"name": "Existing Customer"},
            }
        )
        xero_finance_rules.write_json_file(rules_path, rules)
        xero_finance_rules.write_json_file(
            snapshot_dir / "invoices.json",
            [
                {
                    "InvoiceID": "invoice-1",
                    "Reference": "INV-AMB",
                    "Contact": {"Name": "Existing Customer"},
                    "Total": 110.0,
                },
                {
                    "InvoiceID": "invoice-2",
                    "Reference": "INV-AMB",
                    "Contact": {"Name": "Existing Customer"},
                    "Total": 110.0,
                },
                {
                    "InvoiceID": "invoice-3",
                    "Reference": "INV-NEAR",
                    "Contact": {"Name": "Existing Customer"},
                    "Total": 109.99,
                },
            ],
        )
        xero_finance_rules.write_json_file(
            candidates_path,
            [
                {
                    "type": "invoice",
                    "reference": "INV-AMB",
                    "contactName": "Existing Customer",
                    "total": 110.0,
                },
                {
                    "type": "invoice",
                    "reference": "INV-NEAR",
                    "contactName": "Existing Customer",
                    "total": 110.0,
                },
            ],
        )

        result = run_cli(
            "audit",
            "dry-run",
            "--rules",
            str(rules_path),
            "--snapshots",
            str(snapshot_dir),
            "--candidates",
            str(candidates_path),
            store=token_path,
        )
        assert result.returncode == 0, result.stderr
        report = json.loads(result.stdout)
        ambiguous = report["candidates"][0]
        assert ambiguous["status"] == "blocked_duplicate"
        assert ambiguous["duplicate_match_count"] == 2
        assert ambiguous["duplicate_ambiguous"] is True
        near = report["candidates"][1]
        assert near["status"] == "ready"
        assert near["duplicate_match_count"] == 0
        assert near["duplicate_ambiguous"] is False


def test_audit_dry_run_builds_bounded_batch_plan_for_ready_candidates() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        rules_path = base / "rules.json"
        snapshot_dir = base / "snapshots"
        candidates_path = base / "candidates.json"
        token_path = base / "tokens.json"
        rules = xero_finance_rules.default_rules_template()
        rules["mappings"]["contact"].append(
            {
                "name": "existing-contact",
                "aliases": ["Existing Customer"],
                "target": {"name": "Existing Customer"},
            }
        )
        xero_finance_rules.write_json_file(rules_path, rules)
        xero_finance_rules.write_json_file(
            candidates_path,
            [
                {"type": "invoice", "reference": f"INV-{index:04d}", "contactName": "Existing Customer", "total": 100 + index}
                for index in range(5)
            ],
        )

        result = run_cli(
            "audit",
            "dry-run",
            "--rules",
            str(rules_path),
            "--snapshots",
            str(snapshot_dir),
            "--candidates",
            str(candidates_path),
            "--max-batch-size",
            "2",
            store=token_path,
        )
        assert result.returncode == 0, result.stderr
        report = json.loads(result.stdout)
        assert report["summary"]["ready"] == 5
        plan = report["batch_plan"]
        assert plan["max_batch_size"] == 2
        assert plan["ready_count"] == 5
        assert plan["batch_count"] == 3
        assert plan["estimated_apply_api_calls"] == 3
        assert plan["groups"][0]["type"] == "invoice"
        assert [batch["candidate_count"] for batch in plan["groups"][0]["batches"]] == [2, 2, 1]
        assert plan["groups"][0]["batches"][0]["candidate_indexes"] == [0, 1]
        assert plan["groups"][0]["batches"][0]["requires_preflight_report"] is True
        assert "unbounded" in plan["rate_limit_notes"][0]


def test_live_check_query_builds_targeted_where_clauses() -> None:
    assert xero_core.live_check_query("invoice", "INV-1001") == 'Reference=="INV-1001"'
    assert xero_core.live_check_query("bill", "BILL-1001") == 'Type=="ACCPAY"&&Reference=="BILL-1001"'
    assert xero_core.live_check_query("contact", 'Example "Customer"') == 'Name=="Example \\"Customer\\""'
    assert xero_core.live_check_query("item", "ABC", field="Name") == 'Name=="ABC"'


def test_audit_apply_report_records_redacted_ledger_entry() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        token_path = base / "tokens.json"
        audit_dir = base / "audit"
        event_path = base / "event.json"
        xero_finance_rules.write_json_file(
            event_path,
            {
                "type": "invoice",
                "action": "create_draft",
                "status": "created",
                "reference": "INV-1003",
                "InvoiceID": "invoice-1003",
                "sourceRowId": "row-1",
                "details": {
                    "message": "Draft created",
                    "access_token": "secret-access-token",
                },
            },
        )

        result = run_cli("audit", "record-apply", "--event", str(event_path), "--audit-dir", str(audit_dir), "--actor", "test", store=token_path)
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        report_path = Path(payload["report"])
        assert report_path.exists()
        report = json.loads(report_path.read_text(encoding="utf-8"))
        assert report["actor"] == "test"
        assert report["result"]["status"] == "created"
        assert report["result"]["details"]["access_token"] != "secret-access-token"

        result = run_cli("audit", "list-apply", "--audit-dir", str(audit_dir), store=token_path)
        assert result.returncode == 0, result.stderr
        ledger = json.loads(result.stdout)
        assert ledger["total_count"] == 1
        assert ledger["summary"]["created"] == 1
        assert ledger["entries"][0]["reference"] == "INV-1003"


def test_snapshots_list_reports_local_reference_snapshots() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        snapshot_dir = base / "snapshots"
        token_path = base / "tokens.json"
        xero_finance_rules.write_json_file(
            snapshot_dir / "accounts.json",
            {
                "schema_version": 1,
                "kind": "accounts",
                "source": "xero-api",
                "fetched_at": 123,
                "records": [{"Code": "200", "Name": "Sales"}],
            },
        )

        result = run_cli("snapshots", "list", "--snapshots", str(snapshot_dir), store=token_path)
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["ok"] is True
        assert payload["snapshots"][0]["kind"] == "accounts"
        assert payload["snapshots"][0]["record_count"] == 1


def test_smoke_accounts_uses_selected_tenant_and_caps_output() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_get_json = xero_core.http_get_json
        original_write_json = xero_core.write_json

        def fake_http_get_json(url: str, headers: dict[str, str]) -> dict[str, object]:
            calls.append({"url": url, "headers": headers})
            return {
                "Accounts": [
                    {"Code": "200", "Name": "Sales"},
                    {"Code": "300", "Name": "Expenses"},
                ]
            }

        try:
            xero_core.http_get_json = fake_http_get_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type("Args", (), {"store": str(store_path), "tenant_id": None, "limit": 1})()
            assert xero_core.command_smoke_accounts(args) == 0
        finally:
            xero_core.http_get_json = original_http_get_json
            xero_core.write_json = original_write_json

        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/Accounts"
        headers = calls[0]["headers"]
        assert isinstance(headers, dict)
        assert headers["xero-tenant-id"] == "tenant-1"
        assert headers["Authorization"] == "Bearer access-token-secret"
        assert outputs[0]["ok"] is True
        assert outputs[0]["account_count"] == 2
        assert outputs[0]["accounts"] == [{"Code": "200", "Name": "Sales"}]
        assert outputs[0]["truncated"] is True


def test_reports_get_builds_expected_endpoint_and_query() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_get_json = xero_core.http_get_json
        original_write_json = xero_core.write_json

        def fake_http_get_json(url: str, headers: dict[str, str]) -> dict[str, object]:
            calls.append({"url": url, "headers": headers})
            return {"Reports": [{"ReportID": "ProfitAndLoss", "ReportName": "Profit and Loss"}]}

        try:
            xero_core.http_get_json = fake_http_get_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "kind": "pnl",
                    "tenant_id": None,
                    "date": None,
                    "from_date": "2026-01-01",
                    "to_date": "2026-01-31",
                    "periods": 3,
                    "timeframe": "MONTH",
                    "standard_layout": True,
                    "payments_only": False,
                    "contact_id": "ignored-for-pnl",
                },
            )()
            assert xero_core.command_reports_get(args) == 0
        finally:
            xero_core.http_get_json = original_http_get_json
            xero_core.write_json = original_write_json

        url = str(calls[0]["url"])
        assert url.startswith(f"{xero_core.ACCOUNTING_API_BASE}/Reports/ProfitAndLoss?")
        assert "fromDate=2026-01-01" in url
        assert "toDate=2026-01-31" in url
        assert "periods=3" in url
        assert "timeframe=MONTH" in url
        assert "standardLayout=true" in url
        assert "contactID" not in url
        headers = calls[0]["headers"]
        assert isinstance(headers, dict)
        assert headers["xero-tenant-id"] == "tenant-1"
        assert headers["Authorization"] == "Bearer access-token-secret"
        assert outputs[0]["kind"] == "profit-and-loss"
        assert outputs[0]["report_count"] == 1
        assert outputs[0]["params"]["fromDate"] == "2026-01-01"


def test_report_kinds_cover_required_read_only_reports() -> None:
    assert set(xero_core.REPORT_KINDS) == {
        "profit-and-loss",
        "balance-sheet",
        "trial-balance",
        "aged-receivables",
        "aged-payables",
    }
    assert xero_core.normalize_report_kind("balancesheet") == "balance-sheet"
    assert xero_core.normalize_report_kind("aged-payables-by-contact") == "aged-payables"


def test_evidence_history_add_note_uses_allowlisted_endpoint() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(method: str, url: str, headers: dict[str, str], payload: dict[str, object]) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers, "payload": payload})
            return {"HistoryRecords": [{"Details": "Evidence checked"}]}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "invoice",
                    "object_id": "invoice-1",
                    "details": "Evidence checked",
                },
            )()
            assert xero_core.command_evidence_history_add_note(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "PUT"
        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/Invoices/invoice-1/History"
        headers = calls[0]["headers"]
        assert isinstance(headers, dict)
        assert headers["xero-tenant-id"] == "tenant-1"
        assert headers["Authorization"] == "Bearer access-token-secret"
        assert calls[0]["payload"] == {"HistoryRecords": [{"Details": "Evidence checked"}]}
        assert outputs[0]["ok"] is True
        assert outputs[0]["kind"] == "invoice"


def test_evidence_attachment_upload_sends_raw_bytes_and_safe_filename() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        file_path = base / "receipt.pdf"
        file_path.write_bytes(b"%PDF-test")
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_bytes = xero_core.http_send_bytes
        original_write_json = xero_core.write_json

        def fake_http_send_bytes(method: str, url: str, headers: dict[str, str], body: bytes, *, content_type: str) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers, "body": body, "content_type": content_type})
            return {"Attachments": [{"FileName": "evidence.pdf"}]}

        try:
            xero_core.http_send_bytes = fake_http_send_bytes
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "manual-journal",
                    "object_id": "journal-1",
                    "file": str(file_path),
                    "filename": "evidence.pdf",
                    "content_type": None,
                },
            )()
            assert xero_core.command_evidence_attachments_upload(args) == 0
        finally:
            xero_core.http_send_bytes = original_http_send_bytes
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "POST"
        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/ManualJournals/journal-1/Attachments/evidence.pdf"
        assert calls[0]["body"] == b"%PDF-test"
        assert calls[0]["content_type"] == "application/pdf"
        assert outputs[0]["byte_count"] == len(b"%PDF-test")
        assert outputs[0]["filename"] == "evidence.pdf"

        try:
            xero_core.evidence_filename("../secret.pdf")
        except xero_core.XeroCliError as exc:
            assert "path separators" in str(exc)
        else:
            raise AssertionError("unsafe attachment filename was accepted")


def test_documents_create_dry_run_wraps_invoice_defaults_without_network() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        payload_path = base / "invoice.json"
        out_path = base / "invoice-dry-run.json"
        payload_path.write_text(
            json.dumps(
                {
                    "InvoiceNumber": "INV-1001",
                    "Contact": {"Name": "Example Customer"},
                    "LineItems": [{"Description": "Build", "Quantity": 1, "UnitAmount": 100, "AccountCode": "200"}],
                    "access_token": "secret-token",
                }
            ),
            encoding="utf-8",
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(*args: object, **kwargs: object) -> dict[str, object]:
            calls.append({"args": args, "kwargs": kwargs})
            return {}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "kind": "invoice",
                    "payload": str(payload_path),
                    "apply": False,
                    "out": str(out_path),
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_documents_create(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls == []
        assert outputs[0]["report"] == str(out_path)
        report = json.loads(out_path.read_text(encoding="utf-8"))
        assert report["mode"] == "dry-run"
        assert report["endpoint"] == "Invoices"
        invoice = report["payload"]["Invoices"][0]
        assert invoice["Type"] == "ACCREC"
        assert invoice["InvoiceNumber"] == "INV-1001"
        assert invoice["access_token"] != "secret-token"


def test_documents_create_apply_posts_bill_and_records_apply_report() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        payload_path = base / "bill.json"
        audit_dir = base / "audit"
        payload_path.write_text(
            json.dumps(
                {
                    "InvoiceNumber": "BILL-1001",
                    "Contact": {"Name": "Supplier"},
                    "LineItems": [{"Description": "Materials", "Quantity": 1, "UnitAmount": 50, "AccountCode": "300"}],
                }
            ),
            encoding="utf-8",
        )
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(method: str, url: str, headers: dict[str, str], payload: dict[str, object]) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers, "payload": payload})
            return {"Invoices": [{"InvoiceID": "bill-1", "InvoiceNumber": "BILL-1001", "Type": "ACCPAY", "Status": "DRAFT"}]}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "bill",
                    "payload": str(payload_path),
                    "apply": True,
                    "preflight_report": None,
                    "confirm_apply_without_preflight": True,
                    "out": None,
                    "audit_dir": str(audit_dir),
                    "actor": "test",
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_documents_create(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "POST"
        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/Invoices?SummarizeErrors=false"
        headers = calls[0]["headers"]
        assert isinstance(headers, dict)
        assert headers["xero-tenant-id"] == "tenant-1"
        posted = calls[0]["payload"]
        assert isinstance(posted, dict)
        assert posted["Invoices"][0]["Type"] == "ACCPAY"
        assert posted["Invoices"][0]["InvoiceNumber"] == "BILL-1001"
        assert outputs[0]["xero_id"] == "bill-1"
        assert outputs[0]["reference"] == "BILL-1001"
        ledger = json.loads((audit_dir / "apply-ledger.jsonl").read_text(encoding="utf-8").splitlines()[0])
        assert ledger["xero_id"] == "bill-1"
        assert ledger["actor"] == "test"
        report = json.loads(Path(ledger["report_path"]).read_text(encoding="utf-8"))
        assert report["result"]["action"] == "api_document_create"
        assert report["result"]["details"]["request"]["Invoices"][0]["Type"] == "ACCPAY"


def test_documents_create_apply_requires_preflight_or_explicit_override() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        payload_path = base / "bill.json"
        payload_path.write_text(json.dumps({"InvoiceNumber": "BILL-1001"}), encoding="utf-8")
        xero_core.TokenStore(store_path).save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        try:
            xero_core.http_send_json = lambda *args, **kwargs: calls.append({"args": args, "kwargs": kwargs}) or {}
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "bill",
                    "payload": str(payload_path),
                    "apply": True,
                    "preflight_report": None,
                    "confirm_apply_without_preflight": False,
                    "out": None,
                    "audit_dir": str(base / "audit"),
                    "actor": "test",
                    "summarize_errors": False,
                },
            )()
            try:
                xero_core.command_documents_create(args)
            except xero_core.XeroCliError as exc:
                assert "--preflight-report" in str(exc)
            else:
                raise AssertionError("bare apply was accepted without preflight")
        finally:
            xero_core.http_send_json = original_http_send_json

        assert calls == []


def test_preflight_rejects_unrelated_expired_modified_and_reused_reports() -> None:
    from unittest import mock

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "preview.json"
        store = Path(folder) / "tokens.json"
        xero_core.TokenStore(store).save({"active_tenant_id": "org-A"})
        args = types.SimpleNamespace(store=str(store), preflight_report=str(path))
        request = dict(operation="documents_create", kind="bill", method="POST", endpoint="Invoices",
                       target="Invoices", payload={"Amount": 10, "access_token": "private-one-same"})
        report = dict(ok=True, mode="dry-run", kind="bill", payload=xero_core.redact_payload(request["payload"]))
        xero_core.issue_mutation_preflight(args, report, **request)

        def reject(candidate, **changes):
            path.write_text(json.dumps(candidate))
            try:
                xero_core.validate_mutation_preflight(args, **{**request, **changes})
            except xero_core.XeroCliError:
                return
            raise AssertionError("Invalid preflight accepted")

        reject({"ok": True, "summary": {"candidate_count": 1, "ready": 1}})
        reject({"ok": True, "mode": "dry-run"})
        reject(dict(report, ok=False))
        reject(dict(report, payload={"Amount": 12}))
        reject(dict(report, preflight=dict(report["preflight"], tenant_id="org-B")))
        reject(report, operation="ap_draft_bill")
        reject(report, method="PUT")
        reject(report, target="Invoices/another")
        reject(report, payload={"Amount": 10, "access_token": "private-two-same"})
        with mock.patch.object(xero_core, "utc_seconds", return_value=report["preflight"]["expires_at"]):
            reject(report)
        path.write_text(json.dumps(report))
        proof = xero_core.validate_mutation_preflight(args, **request)
        xero_core.check_preflight_tenant(proof, "org-A")
        try:
            xero_core.check_preflight_tenant(proof, "org-B")
        except xero_core.XeroCliError:
            pass
        else:
            raise AssertionError("Changed organisation accepted")
        reject(report)


def test_offline_preview_cannot_authorize_a_write() -> None:
    with tempfile.TemporaryDirectory() as folder:
        args = types.SimpleNamespace(store=str(Path(folder) / "absent"))
        report = dict(ok=True, mode="dry-run", kind="invoice")
        xero_core.issue_mutation_preflight(args, report, operation="documents_action", endpoint="Invoices/1/Email",
                                           method="POST", target="Invoices/1/Email", kind="invoice", payload=None)
        assert "id" not in report["preflight"]
        assert not xero_core._preflight_dir(args).exists()


def test_documents_create_apply_accepts_matching_dry_run_preflight_report() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        payload_path = base / "bill.json"
        preflight_path = base / "bill-dry-run.json"
        audit_dir = base / "audit"
        source_payload = {"InvoiceNumber": "BILL-1001", "Contact": {"Name": "Supplier"}}
        payload_path.write_text(json.dumps(source_payload), encoding="utf-8")
        xero_core.TokenStore(store_path).save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(method: str, url: str, headers: dict[str, str], payload: dict[str, object]) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers, "payload": payload})
            return {"Invoices": [{"InvoiceID": "bill-1", "InvoiceNumber": "BILL-1001", "Type": "ACCPAY", "Status": "DRAFT"}]}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "bill",
                    "payload": str(payload_path),
                    "apply": True,
                    "preflight_report": str(preflight_path),
                    "confirm_apply_without_preflight": False,
                    "out": None,
                    "audit_dir": str(audit_dir),
                    "actor": "test",
                    "summarize_errors": False,
                },
            )()
            args.apply, args.out = False, str(preflight_path)
            assert xero_core.command_documents_create(args) == 0
            outputs.clear()
            args.apply, args.out = True, None
            assert xero_core.command_documents_create(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "POST"
        assert outputs[0]["preflight"]["source"] == "dry-run-report"
        assert outputs[0]["preflight"]["path"] == str(preflight_path)


def test_documents_update_dry_run_status_without_network() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        out_path = Path(temp_dir) / "void-dry-run.json"
        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(*args: object, **kwargs: object) -> dict[str, object]:
            calls.append({"args": args, "kwargs": kwargs})
            return {}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "kind": "invoice",
                    "identifier": "INV-123",
                    "payload": None,
                    "status": "VOIDED",
                    "apply": False,
                    "out": str(out_path),
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_documents_update(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls == []
        assert outputs[0]["report"] == str(out_path)
        report = json.loads(out_path.read_text(encoding="utf-8"))
        assert report["mode"] == "dry-run"
        assert report["identifier"] == "INV-123"
        assert report["payload"]["Invoices"][0]["InvoiceNumber"] == "INV-123"
        assert report["payload"]["Invoices"][0]["Status"] == "VOIDED"


def test_documents_update_apply_posts_quote_status_and_records_apply_report() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        audit_dir = base / "audit"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(method: str, url: str, headers: dict[str, str], payload: dict[str, object]) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers, "payload": payload})
            return {"Quotes": [{"QuoteID": "quote-1", "QuoteNumber": "QU-1", "Status": "SENT"}]}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "quote",
                    "identifier": "quote-1",
                    "payload": None,
                    "status": "SENT",
                    "apply": True,
                    "preflight_report": None,
                    "confirm_apply_without_preflight": True,
                    "out": None,
                    "audit_dir": str(audit_dir),
                    "actor": "test",
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_documents_update(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "POST"
        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/Quotes?SummarizeErrors=false"
        headers = calls[0]["headers"]
        assert isinstance(headers, dict)
        assert headers["xero-tenant-id"] == "tenant-1"
        posted = calls[0]["payload"]
        assert isinstance(posted, dict)
        assert posted["Quotes"][0]["QuoteID"] == "quote-1"
        assert posted["Quotes"][0]["Status"] == "SENT"
        assert outputs[0]["status"] == "SENT"
        assert outputs[0]["xero_id"] == "quote-1"
        ledger = json.loads((audit_dir / "apply-ledger.jsonl").read_text(encoding="utf-8").splitlines()[0])
        assert ledger["action"] == "api_document_update"
        assert ledger["status"] == "sent"


def test_documents_action_online_url_dry_run_without_network() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        out_path = Path(temp_dir) / "online-url-dry-run.json"
        result = run_cli(
            "documents",
            "action",
            "invoice",
            "online-url",
            "--identifier",
            "invoice-1",
            "--out",
            str(out_path),
            store=Path(temp_dir) / "tokens.json",
        )
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["mode"] == "dry-run"
        report = json.loads(out_path.read_text(encoding="utf-8"))
        assert report["method"] == "GET"
        assert report["endpoint"] == "Invoices/invoice-1/OnlineInvoice"
        assert report["would_apply"] is False


def test_documents_action_online_url_apply_gets_endpoint_and_records_apply_report() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        audit_dir = base / "audit"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )
        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_get_json = xero_core.http_get_json
        original_write_json = xero_core.write_json

        def fake_http_get_json(url: str, headers: dict[str, str]) -> dict[str, object]:
            calls.append({"url": url, "headers": headers})
            return {"OnlineInvoices": [{"OnlineInvoiceUrl": "https://in.xero.com/example"}]}

        try:
            xero_core.http_get_json = fake_http_get_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "audit_dir": str(audit_dir),
                    "actor": "test",
                    "kind": "invoice",
                    "action": "online-url",
                    "identifier": "invoice-1",
                    "apply": True,
                    "preflight_report": None,
                    "confirm_apply_without_preflight": True,
                    "out": None,
                },
            )()
            assert xero_core.command_documents_action(args) == 0
        finally:
            xero_core.http_get_json = original_http_get_json
            xero_core.write_json = original_write_json

        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/Invoices/invoice-1/OnlineInvoice"
        headers = calls[0]["headers"]
        assert isinstance(headers, dict)
        assert headers["xero-tenant-id"] == "tenant-1"
        assert outputs[0]["response"]["OnlineInvoices"][0]["OnlineInvoiceUrl"] == "https://in.xero.com/example"
        assert outputs[0]["apply_report"]["entry"]["action"] == "api_document_online_url"


def test_documents_action_email_apply_posts_empty_body_and_records_apply_report() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        audit_dir = base / "audit"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )
        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_empty = xero_core.http_send_empty
        original_write_json = xero_core.write_json

        def fake_http_send_empty(method: str, url: str, headers: dict[str, str]) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers})
            return {}

        try:
            xero_core.http_send_empty = fake_http_send_empty
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "audit_dir": str(audit_dir),
                    "actor": "test",
                    "kind": "invoice",
                    "action": "email",
                    "identifier": "invoice-1",
                    "apply": True,
                    "preflight_report": None,
                    "confirm_apply_without_preflight": True,
                    "out": None,
                },
            )()
            assert xero_core.command_documents_action(args) == 0
        finally:
            xero_core.http_send_empty = original_http_send_empty
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "POST"
        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/Invoices/invoice-1/Email"
        headers = calls[0]["headers"]
        assert isinstance(headers, dict)
        assert headers["Authorization"] == "Bearer access-token-secret"
        assert outputs[0]["apply_report"]["entry"]["action"] == "api_document_email"


def test_document_kinds_cover_core_accounting_documents() -> None:
    assert set(xero_core.DOCUMENT_KINDS) == {"invoice", "bill", "quote", "credit-note"}
    assert xero_core.DOCUMENT_ACTIONS == {"online-url", "email"}
    assert xero_core.wrap_document_payload("bill", {"InvoiceNumber": "BILL-1"})["Invoices"][0]["Type"] == "ACCPAY"
    assert xero_core.wrap_document_payload("invoice", [{"InvoiceNumber": "INV-1"}])["Invoices"][0]["Type"] == "ACCREC"
    assert xero_core.wrap_document_payload("quote", {"QuoteNumber": "QU-1"})["Quotes"][0]["QuoteNumber"] == "QU-1"
    assert xero_core.document_update_url("invoice", "INV-1").endswith("/Invoices/INV-1")
    assert xero_core.document_update_url("quote", "quote-1").endswith("/Quotes")


def test_reference_upsert_contact_dry_run_wraps_payload_without_network() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        payload_path = base / "contact.json"
        out_path = base / "contact-dry-run.json"
        payload_path.write_text(json.dumps({"Name": "Example Customer", "access_token": "secret-token"}), encoding="utf-8")

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(*args: object, **kwargs: object) -> dict[str, object]:
            calls.append({"args": args, "kwargs": kwargs})
            return {}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "kind": "contact",
                    "payload": str(payload_path),
                    "method": None,
                    "apply": False,
                    "out": str(out_path),
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_reference_upsert(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls == []
        assert outputs[0]["report"] == str(out_path)
        report = json.loads(out_path.read_text(encoding="utf-8"))
        assert report["method"] == "POST"
        assert report["endpoint"] == "Contacts"
        assert report["payload"]["Contacts"][0]["Name"] == "Example Customer"
        assert report["payload"]["Contacts"][0]["access_token"] != "secret-token"


def test_reference_upsert_item_apply_posts_and_records_apply_report() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        payload_path = base / "item.json"
        audit_dir = base / "audit"
        payload_path.write_text(json.dumps({"Code": "ITEM-1", "Name": "Example Item"}), encoding="utf-8")
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(method: str, url: str, headers: dict[str, str], payload: dict[str, object]) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers, "payload": payload})
            return {"Items": [{"ItemID": "item-1", "Code": "ITEM-1", "Name": "Example Item"}]}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "item",
                    "payload": str(payload_path),
                    "method": None,
                    "apply": True,
                    "preflight_report": None,
                    "confirm_apply_without_preflight": True,
                    "out": None,
                    "audit_dir": str(audit_dir),
                    "actor": "test",
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_reference_upsert(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "POST"
        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/Items?SummarizeErrors=false"
        headers = calls[0]["headers"]
        assert isinstance(headers, dict)
        assert headers["xero-tenant-id"] == "tenant-1"
        posted = calls[0]["payload"]
        assert isinstance(posted, dict)
        assert posted["Items"][0]["Code"] == "ITEM-1"
        assert outputs[0]["xero_id"] == "item-1"
        assert outputs[0]["reference"] == "ITEM-1"
        ledger = json.loads((audit_dir / "apply-ledger.jsonl").read_text(encoding="utf-8").splitlines()[0])
        assert ledger["action"] == "api_reference_upsert"
        assert ledger["reference"] == "ITEM-1"


def test_reference_kinds_cover_api_master_data_helpers() -> None:
    assert set(xero_core.REFERENCE_KINDS) == {"contact", "item", "account", "tracking-category", "tracking-option"}
    assert xero_core.wrap_reference_payload("account", {"Code": "200"})["Accounts"][0]["Code"] == "200"
    option_payload = xero_core.wrap_reference_payload(
        "tracking-option",
        {"TrackingCategoryID": "category-1", "Name": "Adelaide"},
    )
    assert option_payload["Options"][0]["Name"] == "Adelaide"
    assert xero_core.reference_endpoint("tracking-option", option_payload) == "TrackingCategories/category-1/Options"
    assert xero_core.reference_request_payload("tracking-option", option_payload) == {"Options": [{"Name": "Adelaide"}]}
    assert xero_core.reference_method("tracking-option", None) == "PUT"
    assert xero_core.reference_method("account", None) == "PUT"
    assert xero_core.reference_method("contact", "put") == "PUT"


def test_reference_upsert_tracking_option_apply_posts_nested_endpoint_and_records_apply_report() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        payload_path = base / "tracking-option.json"
        audit_dir = base / "audit"
        payload_path.write_text(json.dumps({"TrackingCategoryID": "category-1", "Name": "Adelaide"}), encoding="utf-8")
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(method: str, url: str, headers: dict[str, str], payload: dict[str, object]) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers, "payload": payload})
            return {"Options": [{"TrackingOptionID": "option-1", "Name": "Adelaide", "Status": "ACTIVE"}]}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "tracking-option",
                    "payload": str(payload_path),
                    "method": None,
                    "apply": True,
                    "preflight_report": None,
                    "confirm_apply_without_preflight": True,
                    "out": None,
                    "audit_dir": str(audit_dir),
                    "actor": "test",
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_reference_upsert(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "PUT"
        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/TrackingCategories/category-1/Options?SummarizeErrors=false"
        assert calls[0]["payload"] == {"Options": [{"Name": "Adelaide"}]}
        assert outputs[0]["xero_id"] == "option-1"
        assert outputs[0]["reference"] == "Adelaide"
        ledger = json.loads((audit_dir / "apply-ledger.jsonl").read_text(encoding="utf-8").splitlines()[0])
        assert ledger["type"] == "tracking-option"
        assert ledger["reference"] == "Adelaide"


def test_prework_create_dry_run_wraps_payload_without_network() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        payload_path = base / "payload.json"
        out_path = base / "dry-run.json"
        payload_path.write_text(
            json.dumps({"Reference": "BANK-FEE-1", "Total": 12.34, "access_token": "secret-token"}),
            encoding="utf-8",
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(*args: object, **kwargs: object) -> dict[str, object]:
            calls.append({"args": args, "kwargs": kwargs})
            return {}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "kind": "bank-transaction",
                    "payload": str(payload_path),
                    "apply": False,
                    "out": str(out_path),
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_prework_create(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls == []
        assert outputs[0]["report"] == str(out_path)
        report = json.loads(out_path.read_text(encoding="utf-8"))
        assert report["mode"] == "dry-run"
        assert report["endpoint"] == "BankTransactions"
        assert report["payload"]["BankTransactions"][0]["Reference"] == "BANK-FEE-1"
        assert report["payload"]["BankTransactions"][0]["access_token"] != "secret-token"


def test_prework_create_apply_posts_and_records_apply_report() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        payload_path = base / "payload.json"
        audit_dir = base / "audit"
        payload_path.write_text(
            json.dumps({"Narration": "Accrual", "JournalLines": [{"LineAmount": 1, "AccountCode": "200"}, {"LineAmount": -1, "AccountCode": "300"}]}),
            encoding="utf-8",
        )
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(method: str, url: str, headers: dict[str, str], payload: dict[str, object]) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers, "payload": payload})
            return {"ManualJournals": [{"ManualJournalID": "journal-1", "Narration": "Accrual", "Status": "DRAFT"}]}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "manual-journal",
                    "payload": str(payload_path),
                    "apply": True,
                    "preflight_report": None,
                    "confirm_apply_without_preflight": True,
                    "out": None,
                    "audit_dir": str(audit_dir),
                    "actor": "test",
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_prework_create(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "POST"
        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/ManualJournals?SummarizeErrors=false"
        headers = calls[0]["headers"]
        assert isinstance(headers, dict)
        assert headers["xero-tenant-id"] == "tenant-1"
        posted = calls[0]["payload"]
        assert isinstance(posted, dict)
        assert posted["ManualJournals"][0]["Narration"] == "Accrual"
        assert outputs[0]["xero_id"] == "journal-1"
        ledger = json.loads((audit_dir / "apply-ledger.jsonl").read_text(encoding="utf-8").splitlines()[0])
        assert ledger["xero_id"] == "journal-1"
        assert ledger["actor"] == "test"


def test_prework_batch_payment_dry_run_and_apply_shape() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        store_path = base / "tokens.json"
        payload_path = base / "batch-payment.json"
        audit_dir = base / "audit"
        payload_path.write_text(
            json.dumps(
                {
                    "Reference": "BATCH-1001",
                    "BankAccount": {"AccountID": "bank-account-1"},
                    "Payments": [{"PaymentID": "payment-1"}],
                }
            ),
            encoding="utf-8",
        )
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )

        dry_outputs: list[dict[str, object]] = []
        original_write_json = xero_core.write_json
        try:
            xero_core.write_json = lambda payload: dry_outputs.append(payload)
            dry_args = type(
                "Args",
                (),
                {
                    "kind": "batch-payment",
                    "payload": str(payload_path),
                    "apply": False,
                    "out": None,
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_prework_create(dry_args) == 0
        finally:
            xero_core.write_json = original_write_json

        assert dry_outputs[0]["payload"]["BatchPayments"][0]["Reference"] == "BATCH-1001"

        calls: list[dict[str, object]] = []
        outputs: list[dict[str, object]] = []
        original_http_send_json = xero_core.http_send_json
        original_write_json = xero_core.write_json

        def fake_http_send_json(method: str, url: str, headers: dict[str, str], payload: dict[str, object]) -> dict[str, object]:
            calls.append({"method": method, "url": url, "headers": headers, "payload": payload})
            return {"BatchPayments": [{"BatchPaymentID": "batch-payment-1", "Reference": "BATCH-1001", "Status": "AUTHORISED"}]}

        try:
            xero_core.http_send_json = fake_http_send_json
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "kind": "batch-payment",
                    "payload": str(payload_path),
                    "apply": True,
                    "preflight_report": None,
                    "confirm_apply_without_preflight": True,
                    "out": None,
                    "audit_dir": str(audit_dir),
                    "actor": "test",
                    "summarize_errors": False,
                },
            )()
            assert xero_core.command_prework_create(args) == 0
        finally:
            xero_core.http_send_json = original_http_send_json
            xero_core.write_json = original_write_json

        assert calls[0]["method"] == "POST"
        assert calls[0]["url"] == f"{xero_core.ACCOUNTING_API_BASE}/BatchPayments?SummarizeErrors=false"
        posted = calls[0]["payload"]
        assert isinstance(posted, dict)
        assert posted["BatchPayments"][0]["Reference"] == "BATCH-1001"
        assert outputs[0]["xero_id"] == "batch-payment-1"
        ledger = json.loads((audit_dir / "apply-ledger.jsonl").read_text(encoding="utf-8").splitlines()[0])
        assert ledger["type"] == "batch-payment"
        assert ledger["reference"] == "BATCH-1001"
        assert ledger["xero_id"] == "batch-payment-1"


def test_prework_kinds_cover_reconciliation_api_prework() -> None:
    assert set(xero_core.PREWORK_KINDS) == {
        "payment",
        "batch-payment",
        "bank-transaction",
        "bank-transfer",
        "manual-journal",
    }


def test_operation_lock_acquire_queue_release_and_status_cli() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        lock_path = base / "operation-lock.json"
        token_path = base / "tokens.json"

        result = run_cli("lock", "acquire", "--holder", "catalog-refresh", "--ttl", "60", "--lock-store", str(lock_path), store=token_path)
        assert result.returncode == 0, result.stderr
        lease = json.loads(result.stdout)
        assert lease["acquired"] is True
        assert lease["holder"] == "catalog-refresh"

        result = run_cli("lock", "acquire", "--holder", "batch-write", "--timeout", "60", "--lock-store", str(lock_path), store=token_path)
        assert result.returncode == 1
        queued = json.loads(result.stdout)
        assert queued["queued"] is True
        assert queued["held_by"] == "catalog-refresh"
        assert queued["queue_length"] == 1

        result = run_cli("lock", "status", "--lock-store", str(lock_path), store=token_path)
        assert result.returncode == 0, result.stderr
        status = json.loads(result.stdout)
        assert status["held"] is True
        assert status["current"]["holder"] == "catalog-refresh"
        assert status["queue_length"] == 1

        result = run_cli("lock", "release", lease["lease_id"], "--lock-store", str(lock_path), store=token_path)
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout)["released"] is True

        result = run_cli("lock", "status", "--lock-store", str(lock_path), store=token_path)
        assert result.returncode == 0, result.stderr
        status = json.loads(result.stdout)
        assert status["held"] is False
        assert status["queue_length"] == 1


def test_operation_lock_prunes_expired_current_lease() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        lock_path = base / "operation-lock.json"
        token_path = base / "tokens.json"
        xero_finance_rules.write_json_file(
            lock_path,
            {
                "schema_version": 1,
                "current": {
                    "lease_id": "lease_old",
                    "holder": "old-holder",
                    "request_id": "request_old",
                    "acquired_at": 1,
                    "expires_at": 1,
                },
                "queue": [],
            },
        )

        result = run_cli("lock", "status", "--lock-store", str(lock_path), store=token_path)
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout)["held"] is False

        result = run_cli("lock", "acquire", "--holder", "new-holder", "--lock-store", str(lock_path), store=token_path)
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["acquired"] is True
        assert payload["holder"] == "new-holder"


def test_official_mcp_client_patch_injects_local_token_provider() -> None:
    sample = """import axios from "axios";
import dotenv from "dotenv";
const client_id = process.env.XERO_CLIENT_ID;
const client_secret = process.env.XERO_CLIENT_SECRET;
const bearer_token = process.env.XERO_CLIENT_BEARER_TOKEN;
const grant_type = "client_credentials";
if (!bearer_token && (!client_id || !client_secret)) {
    throw Error("Environment Variables not set - please check your .env file");
}
class BearerTokenXeroClient extends MCPXeroClient {
    bearerToken;
    constructor(config) {
        super();
        this.bearerToken = config.bearerToken;
    }
    async authenticate() {
        this.setTokenSet({
            access_token: this.bearerToken,
        });
        await this.updateTenants();
    }
}
export const xeroClient = bearer_token
    ? new BearerTokenXeroClient({
        bearerToken: bearer_token,
    })
    : new CustomConnectionsXeroClient({
        clientId: client_id,
        clientSecret: client_secret,
        grantType: grant_type,
    });
"""
    patched = xero_mcp_local.patch_client_source(sample)
    assert xero_mcp_local.PATCH_MARKER in patched
    assert xero_mcp_local.GOVERNOR_MARKER in patched
    assert xero_mcp_local.SHARED_GOVERNOR_MARKER in patched
    assert xero_mcp_local.HEADER_OBSERVER_MARKER in patched
    assert xero_mcp_local.DAY_BREAKER_MARKER in patched
    assert xero_mcp_local.RATE_PROBLEM_MARKER in patched
    assert 'execFileSync(cli, ["auth", "token"]' in patched
    assert "installRateLimitProxies" in patched
    assert "ARC_FORGE_XERO_RATE_LIMIT_STORE" in patched
    assert "parseRetryAfterMs" in patched
    assert "observeRateHeaders" in patched
    assert "retry_after_ms" in patched
    assert "X-MinLimit-Remaining".lower() in patched
    assert "x-rate-limit-problem" in patched
    assert "applyObservedRatePressure" in patched
    assert "rate_limit_problem" in patched
    assert "last_observed_pressure" in patched
    assert "tenant_id: rateGovernor.tenantId" in patched
    assert "tenant_budget_scope" in patched
    assert "rateGovernor.tenantId = token.tenant_id;" in patched
    assert "ARC_FORGE_XERO_DAY_LIMIT_OPEN" in patched
    assert "dayLimitCircuitOpen" in patched
    assert "local_auth" in patched
    assert patched == xero_mcp_local.patch_client_source(patched)


def test_official_mcp_client_patch_upgrades_local_token_only_patch() -> None:
    sample = """import axios from "axios";
import { execFileSync } from "node:child_process";
import dotenv from "dotenv";
const client_id = process.env.XERO_CLIENT_ID;
const client_secret = process.env.XERO_CLIENT_SECRET;
const bearer_token = process.env.XERO_CLIENT_BEARER_TOKEN;
const grant_type = "client_credentials";
const local_auth = process.env.ARC_FORGE_XERO_USE_LOCAL_AUTH === "1";
if (!local_auth && !bearer_token && (!client_id || !client_secret)) {
    throw Error("Environment Variables not set - please check your .env file");
}
class BearerTokenXeroClient extends MCPXeroClient {
    bearerToken;
    constructor(config) {
        super();
        this.bearerToken = config.bearerToken;
    }
    async authenticate() {
        this.setTokenSet({
            access_token: this.bearerToken,
        });
        await this.updateTenants();
    }
}
class LocalTokenXeroClient extends MCPXeroClient {
    // arc-forge-local-token-provider
    async authenticate() {
        const cli = process.env.ARC_FORGE_XERO_CLI;
        const output = execFileSync(cli, ["auth", "token"], {
            encoding: "utf8",
            env: process.env,
            stdio: ["ignore", "pipe", "pipe"],
        });
        const token = JSON.parse(output);
        this.tenantId = token.tenant_id;
        this.setTokenSet({
            access_token: token.access_token,
            token_type: token.token_type || "Bearer",
        });
    }
}
export const xeroClient = local_auth
    ? new LocalTokenXeroClient()
    : bearer_token
        ? new BearerTokenXeroClient({
            bearerToken: bearer_token,
        })
        : new CustomConnectionsXeroClient({
            clientId: client_id,
            clientSecret: client_secret,
            grantType: grant_type,
        });
"""
    patched = xero_mcp_local.patch_client_source(sample)
    assert xero_mcp_local.PATCH_MARKER in patched
    assert xero_mcp_local.GOVERNOR_MARKER in patched
    assert xero_mcp_local.HEADER_OBSERVER_MARKER in patched
    assert xero_mcp_local.DAY_BREAKER_MARKER in patched
    assert xero_mcp_local.RATE_PROBLEM_MARKER in patched
    assert 'import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";' in patched
    assert "constructor() {\n        super();\n        installRateLimitProxies(this);" in patched
    assert "tryAcquireSharedRateBudget" in patched
    assert "ARC_FORGE_XERO_SHARED_RATE_LIMIT_STORE" in patched
    assert "parseRetryAfterMs" in patched
    assert "observeRateHeaders" in patched
    assert "max_retry_sleep_ms" in patched
    assert "tenant_id: rateGovernor.tenantId" in patched
    assert "tenant_budget_scope" in patched
    assert "rateGovernor.tenantId = token.tenant_id;" in patched
    assert "ARC_FORGE_XERO_DAY_LIMIT_OPEN" in patched
    assert "applyObservedRatePressure" in patched


def test_official_mcp_client_patch_upgrades_existing_governor_patch() -> None:
    sample = """import axios from "axios";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import dotenv from "dotenv";
const rateGovernor = {
    // arc-forge-rate-governor
    inFlight: 0,
    queue: [],
    minuteWindow: [],
    appMinuteWindow: [],
    dayKey: "",
    dayCount: 0,
    lastOperation: null,
    config: {
        maxConcurrent: Number(process.env.ARC_FORGE_XERO_MAX_CONCURRENT || "4"),
        maxPerMinute: Number(process.env.ARC_FORGE_XERO_MAX_PER_MINUTE || "55"),
        dayLimit: Number(process.env.ARC_FORGE_XERO_DAY_LIMIT || "5000"),
        appMinuteLimit: Number(process.env.ARC_FORGE_XERO_APP_MINUTE_LIMIT || "10000"),
        minuteWindowMs: 60000,
    },
};
function pruneRateWindows(now) {
    return now;
}
function rateStatusPayload(operation = null) {
    return {
        day_count: rateGovernor.dayCount,
        limits: {
            app_minute_limit: rateGovernor.config.appMinuteLimit,
        },
    };
}
function writeRateStatus(operation = null) {
    return operation;
}
function tryStartNextRateOperation() {
}
function acquireXeroRateSlot(operation) {
    return Promise.resolve(operation);
}
function releaseXeroRateSlot(operation) {
    return operation;
}
function rateLimitApi(api, label) {
    if (!api || api.__arcForgeRateLimited) {
        return api;
    }
    const proxy = new Proxy(api, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (typeof value !== "function") {
                return value;
            }
            return async (...args) => {
                const operation = `${label}.${String(prop)}`;
                await acquireXeroRateSlot(operation);
                try {
                    return await value.apply(target, args);
                }
                finally {
                    releaseXeroRateSlot(operation);
                }
            };
        },
    });
    Object.defineProperty(proxy, "__arcForgeRateLimited", { value: true });
    return proxy;
}
class LocalTokenXeroClient extends MCPXeroClient {
    // arc-forge-local-token-provider
    constructor() {
        super();
        installRateLimitProxies(this);
    }
    async authenticate() {
        installRateLimitProxies(this);
    }
}
"""
    patched = xero_mcp_local.patch_client_source(sample)
    assert xero_mcp_local.SHARED_GOVERNOR_MARKER in patched
    assert xero_mcp_local.HEADER_OBSERVER_MARKER in patched
    assert xero_mcp_local.DAY_BREAKER_MARKER in patched
    assert xero_mcp_local.RATE_PROBLEM_MARKER in patched
    assert "parseRetryAfterMs" in patched
    assert "observeRateHeaders" in patched
    assert "max_retry_sleep_ms" in patched
    assert "await sleepRate(sleepMs);" in patched
    assert "tenantId: null" in patched
    assert "tenant_id: rateGovernor.tenantId" in patched
    assert "tenant_budget_scope" in patched
    assert "dayLimitCircuitOpen" in patched
    assert "x-rate-limit-problem" in patched
    assert "rateGovernor.dayCount = Math.max(rateGovernor.dayCount, rateGovernor.config.dayLimit)" in patched


def test_mcp_print_config_supports_harness_shapes() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        root = Path(temp_dir)
        args = type(
            "Args",
            (),
            {
                "cache": str(root),
                "version": xero_mcp_local.DEFAULT_VERSION,
                "harness": "claude-desktop",
            },
        )()
        target = xero_mcp_local.package_dir(root, xero_mcp_local.DEFAULT_VERSION)
        assert target == root / f"xeroapi-xero-mcp-server-{xero_mcp_local.DEFAULT_VERSION}" / "package"

        result = subprocess.run(
            [str(ROOT / "extensions" / "xero" / "connector" / "mcp" / "xero-mcp-local"), "--cache", str(root), "print-config", "--harness", "claude-desktop"],
            cwd=ROOT,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["harness"] == "claude-desktop"
        servers = payload["xero_mcp"]["mcpServers"]
        assert list(servers.keys()) == ["xero"], "single xero aggregator only"
        assert servers["xero"]["args"] == ["run"]
        assert Path(servers["xero"]["command"]).resolve() == (ROOT / "extensions" / "xero" / "connector" / "mcp" / "xero-mcp").resolve()
        assert "xero-plugin-tools" not in servers
        assert "env" not in servers["xero"]

        result = subprocess.run(
            [str(ROOT / "extensions" / "xero" / "connector" / "mcp" / "xero-mcp-local"), "--cache", str(root), "print-config", "--harness", "codex"],
            cwd=ROOT,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        toml = payload["xero_mcp"]["toml"]
        assert "[mcp_servers.xero]" in toml
        assert "[mcp_servers.xero-plugin-tools]" not in toml
        assert "[mcp_servers.xero.env]" not in toml
        assert "XERO_TOKEN_STORE" not in toml


def test_mcp_print_config_uses_local_wrappers_without_developer_credentials() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        root = Path(temp_dir)
        result = subprocess.run(
            [str(ROOT / "extensions" / "xero" / "connector" / "mcp" / "xero-mcp-local"), "--cache", str(root), "print-config", "--harness", "generic"],
            cwd=ROOT,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        servers = payload["xero_mcp"]
        assert list(servers.keys()) == ["xero"], "single xero aggregator only"
        assert Path(servers["xero"]["command"]).resolve() == (ROOT / "extensions" / "xero" / "connector" / "mcp" / "xero-mcp").resolve()
        assert "xero-plugin-tools" not in servers
        env = servers["xero"].get("env") or {}
        assert "XERO_TOKEN_STORE" not in env
        assert "XERO_CLIENT_ID" not in env
        assert "XERO_CLIENT_SECRET" not in env
        assert "XERO_CLIENT_BEARER_TOKEN" not in env
        assert "ARC_FORGE_XERO_CLIENT_ID" not in env


def test_plugin_mcp_json_resolves_repo_local_entrypoints_without_developer_credentials() -> None:
    config_path = ROOT / "extensions" / "xero" / ".mcp.json"
    config = json.loads(config_path.read_text(encoding="utf-8"))
    servers = config["mcpServers"]
    # Single aggregator server since the two-backend unification
    assert sorted(servers) == ["xero"]
    for name, server in servers.items():
        assert server["command"] == "bash"
        assert server["args"] == [
            "-lc",
            'exec "$HOME/repos/platform-core/extensions/xero/connector/mcp/xero-mcp" run',
        ]
        env = server.get("env") or {}
        assert "XERO_TOKEN_STORE" not in env
        assert "XERO_CLIENT_ID" not in env
        assert "XERO_CLIENT_SECRET" not in env
        assert "XERO_CLIENT_BEARER_TOKEN" not in env
        assert "ARC_FORGE_XERO_CLIENT_ID" not in env


def test_mcp_status_reports_missing_cache_without_network() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        root = Path(temp_dir)
        local_cli = root / "xero"
        local_cli.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        local_cli.chmod(local_cli.stat().st_mode | stat.S_IXUSR)
        args = type(
            "Args",
            (),
            {
                "cache": str(root / "cache"),
                "version": xero_mcp_local.DEFAULT_VERSION,
                "xero_cli": str(local_cli),
                "rate_store": str(root / "rate.json"),
                "shared_rate_store": str(root / "shared-rate.json"),
                "store": None,
            },
        )()
        original_which = xero_mcp_local.shutil.which
        try:
            xero_mcp_local.shutil.which = lambda name: f"/usr/bin/{name}" if name in {"node", "npm"} else None
            payload = xero_mcp_local.inspect_cached_package(args)
        finally:
            xero_mcp_local.shutil.which = original_which
        assert payload["ok"] is False
        assert payload["checks"]["package_present"] is False
        assert payload["patch"]["local_token_provider"] is False
        assert any("prepare" in step for step in payload["next_steps"])


def test_mcp_status_reports_patched_cached_package() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        root = Path(temp_dir)
        local_cli = root / "xero"
        local_cli.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        local_cli.chmod(local_cli.stat().st_mode | stat.S_IXUSR)
        target = xero_mcp_local.package_dir(root / "cache", xero_mcp_local.DEFAULT_VERSION)
        client_path = target / "dist" / "clients" / "xero-client.js"
        client_path.parent.mkdir(parents=True)
        (target / "dist" / "index.js").write_text("console.log('mcp');\n", encoding="utf-8")
        client_path.write_text(
            "\n".join(
                [
                    xero_mcp_local.PATCH_MARKER,
                    xero_mcp_local.GOVERNOR_MARKER,
                    xero_mcp_local.SHARED_GOVERNOR_MARKER,
                    xero_mcp_local.HEADER_OBSERVER_MARKER,
                    xero_mcp_local.DAY_BREAKER_MARKER,
                    xero_mcp_local.RATE_PROBLEM_MARKER,
                    "tenant_id: rateGovernor.tenantId",
                    xero_mcp_local.TENANT_STATUS_MARKER,
                ]
            ),
            encoding="utf-8",
        )
        rate_store = root / "rate.json"
        rate_store.write_text(json.dumps({"source": "xero-mcp-local", "tenant_id": "tenant-1"}), encoding="utf-8")
        args = type(
            "Args",
            (),
            {
                "cache": str(root / "cache"),
                "version": xero_mcp_local.DEFAULT_VERSION,
                "xero_cli": str(local_cli),
                "rate_store": str(rate_store),
                "shared_rate_store": str(root / "shared-rate.json"),
                "store": None,
            },
        )()
        original_which = xero_mcp_local.shutil.which
        try:
            xero_mcp_local.shutil.which = lambda name: f"/usr/bin/{name}" if name in {"node", "npm"} else None
            payload = xero_mcp_local.inspect_cached_package(args)
        finally:
            xero_mcp_local.shutil.which = original_which
        assert payload["ok"] is True
        assert payload["checks"]["patch_complete"] is True
        assert payload["patch"]["rate_problem_observer"] is True
        assert payload["patch"]["shared_rate_budget"] is True
        assert payload["patch"]["tenant_status"] is True
        assert payload["rate_status"]["payload"]["tenant_id"] == "tenant-1"
        assert payload["shared_rate_budget"]["path"].endswith("shared-rate.json")


def test_mcp_surface_inventory_maps_official_and_local_companion_coverage() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        root = Path(temp_dir)
        target = xero_mcp_local.package_dir(root / "cache", xero_mcp_local.DEFAULT_VERSION)
        tools_dir = target / "dist" / "tools" / "list"
        tools_dir.mkdir(parents=True)
        (tools_dir / "list-contacts.tool.js").write_text(
            'const ListContactsTool = CreateXeroTool("list-contacts", "List contacts", {}, async () => {});\n',
            encoding="utf-8",
        )
        (tools_dir / "list-accounts.tool.js").write_text(
            'const ListAccountsTool = CreateXeroTool("list-accounts", "List accounts", {}, async () => {});\n',
            encoding="utf-8",
        )
        create_dir = target / "dist" / "tools" / "create"
        create_dir.mkdir(parents=True)
        (create_dir / "create-payment.tool.js").write_text(
            'const CreatePaymentTool = CreateXeroTool("create-payment", "Create payment", {}, async () => {});\n',
            encoding="utf-8",
        )
        (create_dir / "create-tracking-options.tool.js").write_text(
            'const CreateTrackingOptionsTool = CreateXeroTool("create-tracking-options", "Create tracking options", {}, async () => {});\n',
            encoding="utf-8",
        )
        args = type("Args", (), {"cache": str(root / "cache"), "version": xero_mcp_local.DEFAULT_VERSION, "strict": False})()
        report = xero_mcp_local.build_surface_report(args)
        assert report["package_present"] is True
        assert report["official_tool_count"] == 4
        assert "list-contacts" in report["official_tools"]
        assert report["categories"]["contacts"]["official_present"] == ["list-contacts"]
        assert report["categories"]["accounts"]["official_present"] == ["list-accounts"]
        assert report["categories"]["batch_payments"]["covered_by"] == ["local-cli"]
        assert "create-tracking-options" in report["categories"]["tracking_categories"]["official_present"]
        assert "xero reference upsert tracking-option" in report["categories"]["tracking_categories"]["local_companion"]
        assert "batch_payments" in report["official_only_gaps_covered_by_local_cli"]
        safety = report["mutation_safety"]
        assert safety["mutating_tool_count"] == 2
        assert safety["covered_by_local_preflight_count"] == 2
        assert safety["items"][0]["tool"] == "create-payment"
        assert safety["items"][0]["requires_operator_preflight_route"] is True
        assert safety["items"][0]["local_preflight_alternatives"] == ["xero prework create payment --preflight-report <report>"]
        assert safety["items"][1]["tool"] == "create-tracking-options"
        assert safety["items"][1]["local_preflight_alternatives"] == ["xero reference upsert tracking-option --preflight-report <report>"]
        assert safety["policy"]["official_mcp_full_power"] is False
        assert report["ok"] is True


def test_mcp_protocol_helpers_extract_tools_and_required_names() -> None:
    init_request = xero_mcp_local.mcp_request(
        1,
        "initialize",
        {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "test", "version": "0.1.0"},
        },
    )
    assert init_request["jsonrpc"] == "2.0"
    assert init_request["id"] == 1
    assert init_request["method"] == "initialize"
    assert xero_mcp_local.mcp_initialized_notification()["method"] == "notifications/initialized"

    tools_response = {
        "jsonrpc": "2.0",
        "id": 2,
        "result": {
            "tools": [
                {"name": "create-invoice", "description": "Create invoice"},
                {"name": "list-contacts", "description": "List contacts"},
                {"description": "missing name"},
            ]
        },
    }
    names = xero_mcp_local.extract_protocol_tool_names(tools_response)
    assert names == ["create-invoice", "list-contacts"]
    required = xero_mcp_local.protocol_required_tools()
    assert "list-contacts" in required
    assert "create-invoice" not in required
    assert "create-batch-payment" not in required


def test_mcp_live_smoke_helpers_summarize_tool_calls_without_secret_leakage() -> None:
    tools_response = {
        "jsonrpc": "2.0",
        "id": 2,
        "result": {
            "tools": [
                {"name": "list-organisation-details", "description": "List org"},
                {"name": "list-accounts", "description": "List accounts"},
            ]
        },
    }
    assert sorted(xero_mcp_local.extract_protocol_tool_lookup(tools_response)) == ["list-accounts", "list-organisation-details"]

    call_response = {
        "jsonrpc": "2.0",
        "id": 3,
        "result": {
            "content": [
                {"type": "text", "text": "Organisation Details:\nName: Arc Forge\nAuthorization: Bearer secret-token-value"}
            ]
        },
    }
    summary = xero_mcp_local.summarize_tool_call_response(call_response)
    assert summary["content_count"] == 1
    assert summary["text_item_count"] == 1
    assert summary["is_error"] is False
    assert summary["first_text_preview"] == "[redacted]"


def test_plugin_mcp_catalog_and_protocol_handlers() -> None:
    catalog = xero_workflows_mcp.tool_catalog()
    names = [item["name"] for item in catalog]
    assert "xero_prework_create" in names
    assert "xero_audit_dry_run" in names
    assert "xero_documents_action" in names
    assert "xero_reconcile_cdp" not in names
    assert "xero_evidence_attachments" in names
    assert "xero_evidence_audit" in names
    assert "xero_bills_inbox" in names
    assert "xero_bills_review" in names
    assert "xero_bills_learn" in names
    reference_tool = next(item for item in catalog if item["name"] == "xero_reference_upsert")
    reference_kind_enum = reference_tool["inputSchema"]["properties"]["kind"]["enum"]
    assert "tracking-option" in reference_kind_enum

    init = xero_workflows_mcp.handle_request(
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05"}}
    )
    assert init["result"]["serverInfo"]["name"] == "xero-workflows"
    tools = xero_workflows_mcp.handle_request({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    assert len(tools["result"]["tools"]) == len(catalog)


def test_plugin_mcp_builds_cli_commands_with_temp_payloads() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        temp = Path(temp_dir)
        args = type("Args", (), {"xero_cli": str(CLI)})()
        command = xero_workflows_mcp.build_cli_command(
            "xero_prework_create",
            {"kind": "batch-payment", "payload": {"Reference": "BP-1"}, "apply": False},
            temp,
            args,
        )
        assert command[:4] == [str(CLI), "prework", "create", "batch-payment"]
        payload_path = Path(command[command.index("--payload") + 1])
        assert payload_path.exists()
        assert json.loads(payload_path.read_text(encoding="utf-8"))["Reference"] == "BP-1"
        assert "--apply" not in command

        dry_run_command = xero_workflows_mcp.build_cli_command(
            "xero_audit_dry_run",
            {"candidates": [{"type": "invoice", "reference": "INV-1"}], "max_batch_size": 3},
            temp,
            args,
        )
        assert dry_run_command[:3] == [str(CLI), "audit", "dry-run"]
        assert dry_run_command[dry_run_command.index("--max-batch-size") + 1] == "3"

        rules_command = xero_workflows_mcp.build_cli_command(
            "xero_rules",
            {
                "action": "upsert-mapping",
                "kind": "contact",
                "name": "example-contact",
                "aliases": ["Example Customer"],
                "target": {"name": "Example Customer Pty Ltd"},
            },
            temp,
            args,
        )
        assert rules_command[:4] == [str(CLI), "rules", "upsert-mapping", "contact"]
        assert "--target-file" in rules_command
        target_path = Path(rules_command[rules_command.index("--target-file") + 1])
        assert json.loads(target_path.read_text(encoding="utf-8"))["name"] == "Example Customer Pty Ltd"
        assert rules_command[rules_command.index("--alias") + 1] == "Example Customer"

        action_command = xero_workflows_mcp.build_cli_command(
            "xero_documents_action",
            {
                "kind": "invoice",
                "action": "email",
                "identifier": "invoice-1",
                "apply": True,
                "actor": "test",
                "preflight_report": str(temp / "invoice-action-dry-run.json"),
            },
            temp,
            args,
        )
        assert action_command[:5] == [str(CLI), "documents", "action", "invoice", "email"]
        assert action_command[action_command.index("--identifier") + 1] == "invoice-1"
        assert "--apply" in action_command
        assert action_command[action_command.index("--actor") + 1] == "test"
        assert action_command[action_command.index("--preflight-report") + 1].endswith("invoice-action-dry-run.json")

        list_command = xero_workflows_mcp.build_cli_command(
            "xero_evidence_attachments",
            {"action": "list", "kind": "bill", "object_id": "invoice-1"},
            temp,
            args,
        )
        assert list_command[-4:] == ["evidence", "attachments", "list", "bill"] or list_command[-5:] == [
            "evidence",
            "attachments",
            "list",
            "bill",
            "invoice-1",
        ]
        assert list_command[-2:] == ["bill", "invoice-1"]

        download_command = xero_workflows_mcp.build_cli_command(
            "xero_evidence_attachments",
            {
                "action": "download",
                "kind": "bill",
                "object_id": "invoice-1",
                "filename": "tax-invoice.pdf",
            },
            temp,
            args,
        )
        assert download_command[download_command.index("evidence") : download_command.index("evidence") + 4] == [
            "evidence",
            "attachments",
            "download",
            "bill",
        ]
        assert download_command[download_command.index("--out") + 1] == str(temp / "attachment")

        inbox_command = xero_workflows_mcp.build_cli_command(
            "xero_bills_inbox",
            {"status": ["DRAFT"], "with_attachments": True, "limit": 10},
            temp,
            args,
        )
        assert inbox_command[inbox_command.index("bills") : inbox_command.index("bills") + 2] == ["bills", "inbox"]
        assert "--with-attachments" in inbox_command
        assert inbox_command[inbox_command.index("--limit") + 1] == "10"

        review_command = xero_workflows_mcp.build_cli_command(
            "xero_bills_review",
            {"invoice_id": "invoice-1", "no_download": True},
            temp,
            args,
        )
        assert review_command[review_command.index("bills") : review_command.index("bills") + 2] == ["bills", "review"]
        assert review_command[review_command.index("--invoice-id") + 1] == "invoice-1"
        assert "--no-download" in review_command

        learn_command = xero_workflows_mcp.build_cli_command(
            "xero_bills_learn",
            {"supplier": "Acme Pty Ltd", "account_code": "485", "tax_type": "INPUT"},
            temp,
            args,
        )
        assert learn_command[learn_command.index("bills") : learn_command.index("bills") + 2] == ["bills", "learn"]
        assert learn_command[learn_command.index("--supplier") + 1] == "Acme Pty Ltd"
        assert learn_command[learn_command.index("--account-code") + 1] == "485"


def test_command_bills_inbox_lists_draft_accpay() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        store_path = Path(temp_dir) / "tokens.json"
        store = xero_core.TokenStore(store_path)
        store.save(
            {
                "xero_user_email": "approved@example.test",
                "access_token": "access-token-secret",
                "refresh_token": "refresh-token-secret",
                "expires_at": xero_core.utc_seconds() + 600,
                "active_tenant_id": "tenant-1",
                "tenants": [{"tenantId": "tenant-1"}],
            }
        )
        outputs: list[dict[str, object]] = []
        original_paged = xero_core.paged_accounting_get
        original_write = xero_core.write_json

        def fake_paged(endpoint: str, root_key: str, headers: dict[str, str], *, where: str = "", max_pages: int = 50):
            assert endpoint == "Invoices"
            assert 'Type=="ACCPAY"' in where
            assert 'Status=="DRAFT"' in where
            return [
                {
                    "InvoiceID": "bill-1",
                    "Type": "ACCPAY",
                    "Status": "DRAFT",
                    "Total": 175.0,
                    "HasAttachments": False,
                    "Contact": {"Name": "Australian Taxation Office", "ContactID": "ato-1"},
                    "DateString": "2026-08-25",
                }
            ]

        try:
            xero_core.paged_accounting_get = fake_paged
            xero_core.write_json = lambda payload: outputs.append(payload)
            args = type(
                "Args",
                (),
                {
                    "store": str(store_path),
                    "tenant_id": None,
                    "status": None,
                    "with_attachments": False,
                    "limit": None,
                },
            )()
            assert xero_core.command_bills_inbox(args) == 0
        finally:
            xero_core.paged_accounting_get = original_paged
            xero_core.write_json = original_write

        assert outputs[0]["ok"] is True
        assert outputs[0]["count"] == 1
        assert outputs[0]["bills"][0]["invoice_id"] == "bill-1"
        assert outputs[0]["bills"][0]["xero_ocr_untrusted"] is True


def test_smoke_runner_local_plan_records_required_steps() -> None:
    calls: list[tuple[str, list[str], bool]] = []
    original_run_command = xero_smoke.run_command

    def fake_run_command(name: str, command: list[str], *, required: bool = True, env: dict[str, str] | None = None) -> dict[str, object]:
        calls.append((name, command, required))
        return {
            "name": name,
            "command": command,
            "required": required,
            "ok": True,
            "returncode": 0,
            "stdout_json": {"ok": True},
            "stdout": None,
            "stderr": "",
        }

    try:
        xero_smoke.run_command = fake_run_command
        args = type(
            "Args",
            (),
            {
                "live_api": False,
                "prepare": False,
                "accounts_limit": 5,
                "out_dir": None,
            },
        )()
        report = xero_smoke.build_smoke_report(args)
    finally:
        xero_smoke.run_command = original_run_command

    names = [item[0] for item in calls]
    assert report["ok"] is True
    assert "doctor" in names
    assert "mcp_self_test" in names
    assert "plugin_mcp_self_test" in names
    assert "mcp_print_config_generic" in names
    assert "smoke_organisation" not in names
    assert "reconcile_capture_lines" not in names


def test_validate_xero_readiness_separates_local_and_auth_state() -> None:
    report = {
        "ok": True,
        "steps": [
            {
                "name": "doctor_local",
                "stdout_json": {
                    "base_ok": True,
                    "auth_ok": False,
                    "checks": [
                        {"name": "token_store", "ok": False},
                        {"name": "token_store_encrypted", "ok": False},
                        {"name": "active_tenant", "ok": False},
                    ],
                    "next_steps": ["Create your own Xero app at developer.xero.com, then run `xero auth configure-app --client-id <id>` or set `ARC_FORGE_XERO_CLIENT_ID` before `xero auth login`.", "Run `xero auth login`."],
                },
            },
            {
                "name": "auth_app_config",
                "stdout_json": {
                    "xero_app": {"client_id_configured": False},
                    "next_steps": [
                        "Create your own Xero app (auth code with PKCE) at developer.xero.com with the redirect URI above if it does not already exist.",
                        "Run `xero auth configure-app --client-id <id>` with your app's client id, or set ARC_FORGE_XERO_CLIENT_ID.",
                    ],
                },
            },
            {"name": "rate_status", "stdout_json": {"ok": True}},
            {"name": "lock_status", "stdout_json": {"ok": True}},
            {
                "name": "mcp_status",
                "stdout_json": {
                    "ok": True,
                    "checks": {"package_present": True, "patch_complete": True},
                    "patch": {"local_token_provider": True, "rate_governor": True, "shared_rate_budget": True},
                },
            },
            {"name": "mcp_protocol_smoke", "stdout_json": {"ok": True}},
        ],
    }

    readiness = xero_validate.build_readiness(report)
    assert readiness["local_gate_ok"] is True
    assert readiness["local_base_ready"] is True
    assert readiness["auth_ready"] is False
    assert readiness["live_validation_pending"] is True
    assert readiness["oauth_client_id_configured"] is False
    assert readiness["mcp_ready"] is True
    assert readiness["mcp_protocol_ready"] is True
    assert readiness["rate_governor_status_ready"] is True
    assert readiness["operation_lock_ready"] is True
    assert readiness["next_steps"] == [
        "Run `xero auth configure-app --client-id <id>` with your own Xero app's client ID, or set `ARC_FORGE_XERO_CLIENT_ID`.",
        "Run `xero auth login`, complete Xero login/MFA/consent in the browser, then select a tenant.",
        "Create your own Xero app (auth code with PKCE) at developer.xero.com with the printed localhost redirect URI and scopes.",
    ]


def test_validate_xero_architecture_coverage_maps_target_surfaces() -> None:
    report = {
        "steps": [
            {
                "name": "auth_app_config",
                "stdout_json": {
                    "user_developer_credentials_required": False,
                    "xero_app": {"client_secret_required": False},
                    "oauth_flow": {"pkce": True, "local_cli_captures_callback_only": True},
                },
            },
            {
                "name": "mcp_status",
                "stdout_json": {
                    "wrapper_sets_local_auth": True,
                    "patch": {"local_token_provider": True, "rate_governor": True, "shared_rate_budget": True},
                },
            },
            {
                "name": "rate_status",
                "stdout_json": {"ok": True, "limits": {"day_limit": 5000}},
            },
            {"name": "lock_status", "stdout_json": {"ok": True}},
            {
                "name": "plugin_mcp_self_test",
                "stdout_json": {
                    "ok": True,
                    "required_present": ["xero_audit_dry_run", "xero_prework_create", "xero_reference_upsert"],
                },
            },
            {
                "name": "mcp_surface",
                "stdout_json": {
                    "categories": {category: {"ok": True} for category in xero_validate.REQUIRED_API_CATEGORIES},
                    "mutation_safety": {
                        "mutating_tool_count": 2,
                        "covered_by_local_preflight_count": 2,
                        "items": [
                            {"tool": "create-payment"},
                            {
                                "tool": "create-tracking-options",
                                "local_preflight_alternatives": ["xero reference upsert tracking-option --preflight-report <report>"],
                            },
                        ],
                        "policy": {"official_mcp_full_power": False},
                    },
                },
            },
            {"name": "plugin_validate", "stdout_json": {"ok": True}},
        ],
    }

    # Pin "today" to the manifest's verified_on date so this test does not go
    # red when the 90-day official-docs freshness window passes.
    verified_on = dt.date.fromisoformat(json.loads(xero_validate.OFFICIAL_DOCS.read_text(encoding="utf-8"))["verified_on"])

    class _VerifiedOnDate(dt.date):
        @classmethod
        def today(cls) -> dt.date:
            return verified_on

    original_dt = xero_validate.dt
    xero_validate.dt = types.SimpleNamespace(date=_VerifiedOnDate, datetime=dt.datetime, timedelta=dt.timedelta, timezone=dt.timezone)
    try:
        coverage = xero_validate.build_architecture_coverage(report)
    finally:
        xero_validate.dt = original_dt
    assert coverage["ok"] is True
    assert coverage["failed"] == []
    assert coverage["api_categories"]["missing"] == []
    assert coverage["official_docs"]["ok"] is True
    assert coverage["official_docs"]["stale"] is False
    assert coverage["official_docs"]["missing_source_ids"] == []
    assert {item["area"] for item in coverage["requirements"]} == {
        "api-layer",
        "batch-safety",
        "core",
        "finance-rules",
        "governor",
        "mcp",
        "mcp-write-safety",
        "plugin",
        "single-connection",
        "write-safety",
    }


def test_validate_xero_live_api_delegates_to_smoke_runner_explicitly() -> None:
    calls: list[tuple[str, list[str], bool]] = []
    original_run_step = xero_validate.run_step

    def fake_run_step(name: str, command: list[str], *, required: bool = True) -> dict[str, object]:
        calls.append((name, command, required))
        payload: dict[str, object] = {"ok": True}
        if name == "doctor_local":
            payload = {
                "base_ok": True,
                "auth_ok": True,
                "checks": [
                    {"name": "token_store", "ok": True},
                    {"name": "token_store_encrypted", "ok": True},
                    {"name": "active_tenant", "ok": True},
                ],
                "next_steps": [],
            }
        elif name == "auth_app_config":
            payload = {
                "user_developer_credentials_required": False,
                "xero_app": {"client_id_configured": True, "client_secret_required": False},
                "oauth_flow": {"pkce": True, "local_cli_captures_callback_only": True},
                "next_steps": [],
            }
        elif name == "mcp_status":
            payload = {
                "ok": True,
                "checks": {"package_present": True, "patch_complete": True},
                "patch": {"local_token_provider": True, "rate_governor": True, "shared_rate_budget": True},
                "wrapper_sets_local_auth": True,
            }
        elif name == "mcp_protocol_smoke":
            payload = {"ok": True}
        elif name == "rate_status":
            payload = {"ok": True, "limits": {"day_limit": 5000}}
        elif name == "lock_status":
            payload = {"ok": True}
        elif name == "plugin_mcp_self_test":
            payload = {"ok": True, "required_present": ["xero_audit_dry_run", "xero_prework_create", "xero_reference_upsert"]}
        elif name == "mcp_surface":
            payload = {"categories": {category: {"ok": True} for category in xero_validate.REQUIRED_API_CATEGORIES}}
        elif name == "xero_smoke_live":
            payload = {"ok": True, "summary": {"failed_required": 0}}
        return {
            "name": name,
            "command": command,
            "required": required,
            "ok": True,
            "returncode": 0,
            "stdout_json": payload,
            "stdout": None,
            "stderr": "",
        }

    try:
        xero_validate.run_step = fake_run_step
        args = type(
            "Args",
            (),
            {
                "prepare": False,
                "live_api": True,
                "accounts_limit": 2,
                "out_dir": "/tmp/xero-smoke",
            },
        )()
        report = xero_validate.build_report(args)
    finally:
        xero_validate.run_step = original_run_step

    commands = {name: command for name, command, _required in calls}
    assert report["live_api"] is True
    assert report["readiness"]["live_smoke_ready"] is True
    assert report["summary"]["live_validation_pending"] is False
    assert commands["xero_smoke_live"][:3] == [str(SMOKE_CLI), "--live-api", "--accounts-limit"]
    assert "--out-dir" in commands["xero_smoke_live"]


def test_smoke_runner_live_api_plan_is_explicit() -> None:
    calls: list[tuple[str, list[str], bool]] = []
    original_run_command = xero_smoke.run_command
    original_smoke_dir = xero_smoke.smoke_dir

    def fake_run_command(name: str, command: list[str], *, required: bool = True, env: dict[str, str] | None = None) -> dict[str, object]:
        calls.append((name, command, required))
        return {
            "name": name,
            "command": command,
            "required": required,
            "ok": True,
            "returncode": 0,
            "stdout_json": {"ok": True},
            "stdout": None,
            "stderr": "",
        }

    with tempfile.TemporaryDirectory() as temp_dir:
        try:
            xero_smoke.run_command = fake_run_command
            xero_smoke.smoke_dir = lambda value=None: Path(temp_dir)
            args = type(
                "Args",
                (),
                {
                    "live_api": True,
                    "prepare": True,
                    "accounts_limit": 3,
                    "out_dir": temp_dir,
                },
            )()
            report = xero_smoke.build_smoke_report(args)
        finally:
            xero_smoke.run_command = original_run_command
            xero_smoke.smoke_dir = original_smoke_dir

    names = [item[0] for item in calls]
    commands = {name: command for name, command, _required in calls}
    assert report["ok"] is True
    assert "mcp_prepare" in names
    assert "mcp_protocol_smoke" in names
    assert commands["doctor_strict"][-1] == "--strict"
    assert commands["tenants_refresh"][-1] == "--refresh"
    assert commands["smoke_accounts"][-1] == "3"
    assert "mcp_live_organisation" in names
    assert commands["mcp_live_organisation"][-2:] == ["live-smoke", "--strict"]


def test_evidence_xero_object_iso_date_parses_both_formats() -> None:
    assert xero_core.xero_object_iso_date({"DateString": "2026-05-13T00:00:00"}) == "2026-05-13"
    assert xero_core.xero_object_iso_date({"Date": "/Date(1779667200000+0000)/"}) == "2026-05-25"
    assert xero_core.xero_object_iso_date({}) is None


def test_xero_iso_date_from_value_handles_ms_and_iso() -> None:
    # MS-JSON wire format (what Organisation lock dates use).
    assert xero_core.xero_iso_date_from_value("/Date(1745971200000+0000)/") == "2025-04-30"
    # Already-ISO inputs pass through (truncated to YYYY-MM-DD).
    assert xero_core.xero_iso_date_from_value("2026-06-30") == "2026-06-30"
    assert xero_core.xero_iso_date_from_value("2026-06-30T00:00:00") == "2026-06-30"
    # Empty / non-string / garbage → None.
    assert xero_core.xero_iso_date_from_value("") is None
    assert xero_core.xero_iso_date_from_value(None) is None
    assert xero_core.xero_iso_date_from_value("not-a-date") is None
    # P3: the ±HHMM offset is applied to the epoch (local-date semantics).
    assert xero_core.xero_iso_date_from_value("/Date(1745971200000+1000)/") == "2025-04-30"
    assert xero_core.xero_iso_date_from_value("/Date(1745971200000-1000)/") == "2025-04-29"
    # P3: a negative (pre-epoch) millis value (e.g. .NET DateTime.MinValue) is
    # accepted by the parser where the platform supports it. The exact rendered
    # string is platform-dependent (glibc emits unpadded "1-01-01"; others pad or
    # raise), so don't pin it here — the robust "treated as unset" behaviour is
    # covered by test_org_lock_date_rejects_dotnet_minvalue_sentinel. We only
    # assert the parser doesn't crash and yields a far-past year if it returns one.
    minvalue = xero_core.xero_iso_date_from_value("/Date(-62135596800000+0000)/")
    assert minvalue is None or minvalue.endswith("-01-01")


def test_org_lock_date_rejects_dotnet_minvalue_sentinel() -> None:
    # P3: .NET unset sentinel must read as "no lock" (not freeze nothing silently).
    assert xero_core.org_lock_date({"PeriodLockDate": "/Date(-62135596800000+0000)/"}) is None
    assert xero_core.org_lock_date({"PeriodLockDate": "0001-01-01T00:00:00"}) is None
    # A real date in the future is still accepted.
    assert xero_core.org_lock_date({"PeriodLockDate": "2026-03-31"}) == "2026-03-31"


def test_org_lock_date_parses_ms_format_and_picks_later() -> None:
    # P0 regression: lock dates arrive as MS-JSON, NOT ISO.
    org = {"PeriodLockDate": "/Date(1745971200000+0000)/"}
    assert xero_core.org_lock_date(org) == "2025-04-30"
    # P3: when both are set, return the LATER (more-locking) date.
    org_both = {
        "PeriodLockDate": "/Date(1745971200000+0000)/",  # 2025-04-30
        "EndOfYearLockDate": "/Date(1779667200000+0000)/",  # 2026-05-25
    }
    assert xero_core.org_lock_date(org_both) == "2026-05-25"
    # ISO inputs also work.
    assert xero_core.org_lock_date({"PeriodLockDate": "2026-01-31"}) == "2026-01-31"
    # Neither set → None.
    assert xero_core.org_lock_date({}) is None
    assert xero_core.org_lock_date({"PeriodLockDate": "", "EndOfYearLockDate": None}) is None


def test_org_lock_date_drives_is_frozen_end_to_end() -> None:
    # The P0 bug was invisible because frozen tests used pre-parsed ISO. Prove the
    # MS-date → is_frozen path works without raising. Xero lock dates are
    # INCLUSIVE: a bill dated ON the lock date IS frozen.
    org = {"PeriodLockDate": "/Date(1745971200000+0000)/"}  # 2025-04-30
    lock = xero_core.org_lock_date(org)
    assert xero_core.xero_ap_policy.is_frozen({}, "2025-04-29", lock_date=lock) is True
    assert xero_core.xero_ap_policy.is_frozen({}, "2025-04-30", lock_date=lock) is True  # ON lock → frozen
    assert xero_core.xero_ap_policy.is_frozen({}, "2025-05-01", lock_date=lock) is False  # day after → not


def test_load_org_snapshot_and_singleton_shape(tmp_path_factory: object = None) -> None:
    import tempfile as _tempfile
    with _tempfile.TemporaryDirectory() as temp_dir:
        snap_dir = Path(temp_dir)
        org_payload = {
            "schema_version": 1,
            "kind": "organisation",
            "organisation": {
                "PeriodLockDate": "/Date(1745971200000+0000)/",
                "PaymentTerms": {"Bills": {"Day": 30, "Type": "DAYSAFTERBILLDATE"}},
                "BaseCurrency": "AUD",
            },
        }
        (snap_dir / "organisation.json").write_text(json.dumps(org_payload), encoding="utf-8")
        org = xero_core.load_org_snapshot(str(snap_dir))
        assert org["BaseCurrency"] == "AUD"
        assert xero_core.org_lock_date(org) == "2025-04-30"
        assert xero_core.org_default_payment_terms(org) == {"Bills": {"Day": 30, "Type": "DAYSAFTERBILLDATE"}}
        # Missing snapshot → empty dict (graceful fallback).
        assert xero_core.load_org_snapshot(str(snap_dir / "nope")) == {}


def test_find_contact_in_snapshot_by_id_and_name() -> None:
    import tempfile as _tempfile
    with _tempfile.TemporaryDirectory() as temp_dir:
        snap_dir = Path(temp_dir)
        contacts_payload = {
            "schema_version": 1,
            "kind": "contacts",
            "records": [
                {
                    "ContactID": "11111111-2222-3333-4444-555555555555",
                    "Name": "Acme Supplies Pty Ltd",
                    "PaymentTerms": {"Bills": {"Day": 7, "Type": "DAYSAFTERBILLDATE"}},
                    "PurchasesDefaultAccountCode": "400",
                },
            ],
        }
        (snap_dir / "contacts.json").write_text(json.dumps(contacts_payload), encoding="utf-8")
        # By ContactID.
        rec = xero_core.find_contact_in_snapshot(str(snap_dir), "11111111-2222-3333-4444-555555555555")
        assert rec["Name"] == "Acme Supplies Pty Ltd"
        assert xero_core.contact_payment_terms(rec) == {"Bills": {"Day": 7, "Type": "DAYSAFTERBILLDATE"}}
        # By Name (case-insensitive).
        rec2 = xero_core.find_contact_in_snapshot(str(snap_dir), "acme supplies pty ltd")
        assert rec2["PurchasesDefaultAccountCode"] == "400"
        # Not found → {}.
        assert xero_core.find_contact_in_snapshot(str(snap_dir), "unknown") == {}


def test_contacts_snapshot_kind_is_paged_for_full_detail() -> None:
    # P1: the contacts snapshot MUST be paged so PaymentTerms is captured.
    assert xero_core.SNAPSHOT_KINDS["contacts"].get("paged") is True
    # organisation is the singleton kind.
    assert xero_core.SNAPSHOT_KINDS["organisation"].get("singleton") is True


def _write_org_snapshot(snap_dir, *, lock: str, fetched_at: int) -> None:
    import json as _json
    payload = {
        "schema_version": 1,
        "kind": "organisation",
        "fetched_at": fetched_at,
        "organisation": {"PeriodLockDate": lock},
    }
    (snap_dir / "organisation.json").write_text(_json.dumps(payload), encoding="utf-8")


def test_org_snapshot_fetched_at_reads_epoch() -> None:
    import tempfile as _tempfile
    with _tempfile.TemporaryDirectory() as temp_dir:
        snap_dir = Path(temp_dir)
        _write_org_snapshot(snap_dir, lock="2026-03-31", fetched_at=1700000000)
        assert xero_core.org_snapshot_fetched_at(str(snap_dir)) == 1700000000
        # Missing snapshot → None.
        assert xero_core.org_snapshot_fetched_at(str(snap_dir / "nope")) is None


def test_resolve_org_and_lock_date_stale_snapshot_warns() -> None:
    import io as _io
    import contextlib as _contextlib
    import tempfile as _tempfile
    with _tempfile.TemporaryDirectory() as temp_dir:
        snap_dir = Path(temp_dir)
        now = xero_core.utc_seconds()
        # Fresh snapshot (1 day old) → no warning, snapshot lock returned.
        _write_org_snapshot(snap_dir, lock="2026-03-31", fetched_at=now - 86400)
        err = _io.StringIO()
        with _contextlib.redirect_stderr(err):
            org, lock, source = xero_core.resolve_org_and_lock_date(str(snap_dir))
        assert (lock, source) == ("2026-03-31", "org-snapshot")
        assert "stale" not in err.getvalue()
        # Stale snapshot (10 days old) → warning, still returns the snapshot lock.
        _write_org_snapshot(snap_dir, lock="2026-03-31", fetched_at=now - 10 * 86400)
        err2 = _io.StringIO()
        with _contextlib.redirect_stderr(err2):
            org, lock, source = xero_core.resolve_org_and_lock_date(str(snap_dir))
        assert (lock, source) == ("2026-03-31", "org-snapshot")
        assert "stale" in err2.getvalue()
        assert "10 days old" in err2.getvalue()


def test_resolve_org_and_lock_date_prefer_live_uses_live_lock() -> None:
    import tempfile as _tempfile
    with _tempfile.TemporaryDirectory() as temp_dir:
        snap_dir = Path(temp_dir)
        now = xero_core.utc_seconds()
        # Snapshot has a STALE lock (an old BAS period); live has advanced it.
        _write_org_snapshot(snap_dir, lock="2025-04-30", fetched_at=now - 30 * 86400)
        original = xero_core.fetch_org_live
        try:
            xero_core.fetch_org_live = lambda payload, tenant_id: {"PeriodLockDate": "2026-03-31"}
            # prefer_live=True (evidence-audit behaviour) → use the LIVE lock.
            org, lock, source = xero_core.resolve_org_and_lock_date(
                str(snap_dir), live_auth=({"access_token": "t"}, "tenant-1"), prefer_live=True
            )
        finally:
            xero_core.fetch_org_live = original
        assert lock == "2026-03-31"
        assert source == "live-organisation"


def test_resolve_org_and_lock_date_prefer_live_falls_back_to_snapshot() -> None:
    import tempfile as _tempfile
    with _tempfile.TemporaryDirectory() as temp_dir:
        snap_dir = Path(temp_dir)
        now = xero_core.utc_seconds()
        _write_org_snapshot(snap_dir, lock="2025-04-30", fetched_at=now - 30 * 86400)
        original = xero_core.fetch_org_live

        def _boom(payload, tenant_id):
            raise xero_core.XeroCliError("live GET failed")

        try:
            xero_core.fetch_org_live = _boom
            org, lock, source = xero_core.resolve_org_and_lock_date(
                str(snap_dir), live_auth=({"access_token": "t"}, "tenant-1"), prefer_live=True
            )
        finally:
            xero_core.fetch_org_live = original
        # Live failed → fall back to the snapshot lock.
        assert (lock, source) == ("2025-04-30", "org-snapshot")


def test_resolve_org_and_lock_date_default_snapshot_first_no_network() -> None:
    import tempfile as _tempfile
    with _tempfile.TemporaryDirectory() as temp_dir:
        snap_dir = Path(temp_dir)
        now = xero_core.utc_seconds()
        _write_org_snapshot(snap_dir, lock="2026-03-31", fetched_at=now - 86400)
        original = xero_core.fetch_org_live
        called = {"n": 0}

        def _tracker(payload, tenant_id):
            called["n"] += 1
            return {}

        try:
            xero_core.fetch_org_live = _tracker
            # Default (draft-bill hot path): snapshot has a lock → NO live call.
            org, lock, source = xero_core.resolve_org_and_lock_date(
                str(snap_dir), live_auth=({"access_token": "t"}, "tenant-1")
            )
        finally:
            xero_core.fetch_org_live = original
        assert (lock, source) == ("2026-03-31", "org-snapshot")
        assert called["n"] == 0  # snapshot answered → no network


def test_frozen_boundary_source_names_winning_signal() -> None:
    # Lock-only.
    eff = xero_core.xero_ap_policy.effective_frozen_before({}, lock_date="2026-01-01")
    assert xero_core.frozen_boundary_source({}, "2026-01-01", eff) == "xero-lock-date"
    # Policy-only.
    pol = {"frozen_before": "2026-01-01"}
    eff2 = xero_core.xero_ap_policy.effective_frozen_before(pol, lock_date=None)
    assert xero_core.frozen_boundary_source(pol, None, eff2) == "ap-policy"
    # Both, policy later → ap-policy wins.
    pol3 = {"frozen_before": "2026-01-01"}
    eff3 = xero_core.xero_ap_policy.effective_frozen_before(pol3, lock_date="2025-04-30")
    assert xero_core.frozen_boundary_source(pol3, "2025-04-30", eff3) == "ap-policy"
    # None when no boundary.
    assert xero_core.frozen_boundary_source({}, None, None) is None


def test_evidence_document_status_from_payload() -> None:
    payload = {"Invoices": [{"InvoiceID": "x", "Status": "authorised"}]}
    assert xero_core.document_status_from_payload("bill", payload) == "AUTHORISED"
    assert xero_core.document_status_from_payload("bill", {"Invoices": [{}]}) is None


def test_evidence_manifest_loads_and_validates() -> None:
    import json as _json
    import tempfile as _tempfile

    good = [
        {"file": "/tmp/a.pdf", "kind": "bill", "object_id": "11111111-1111-1111-1111-111111111111"},
        {"file": "/tmp/b.pdf", "kind": "bank-transaction", "match": {"date": "2026-05-13", "amount": 32.99}},
    ]
    with _tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        _json.dump(good, handle)
        path = handle.name
    entries = xero_core.load_attachment_manifest(path)
    assert len(entries) == 2
    assert entries[0]["object_id"] and entries[1]["match"]["amount"] == 32.99
    # Missing object_id AND match must be rejected.
    with _tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        _json.dump([{"file": "/tmp/c.pdf", "kind": "bill"}], handle)
        bad = handle.name
    try:
        xero_core.load_attachment_manifest(bad)
    except xero_core.XeroCliError:
        pass
    else:
        raise AssertionError("expected manifest without object_id/match to raise")


def test_evidence_authorise_gate_skips_non_authorising() -> None:
    class _Args:
        identifier = "INV-1"
        confirm_without_evidence = False
        rules = None

    # Not an AUTHORISED transition → gate is a no-op, no network touched.
    gate = xero_core.enforce_attach_before_authorise(
        _Args(), kind="bill", request_payload={"Invoices": [{"Status": "DRAFT"}]}, headers={},
    )
    assert gate["checked"] is False
    # Non-gated kind → no-op.
    gate2 = xero_core.enforce_attach_before_authorise(
        _Args(), kind="credit-note", request_payload={"CreditNotes": [{"Status": "AUTHORISED"}]}, headers={},
    )
    assert gate2["checked"] is False


def test_summarize_document_batch_reports_per_element_outcomes() -> None:
    request = {"Invoices": [
        {"InvoiceNumber": "INV-1", "Contact": {"Name": "A"}},
        {"InvoiceNumber": "INV-2", "Contact": {"Name": "B"}},
    ]}
    response = {"Invoices": [
        {"InvoiceNumber": "INV-1", "InvoiceID": "id-1", "StatusAttributeString": "OK"},
        {"InvoiceNumber": "INV-2", "StatusAttributeString": "ERROR",
         "ValidationErrors": [{"Message": "Account code 999 is not valid"}]},
    ]}
    summary = xero_core.summarize_document_batch("invoice", request, response)
    assert summary["total"] == 2
    assert summary["succeeded"] == 1
    assert summary["failed"] == 1
    ok_row = summary["results"][0]
    err_row = summary["results"][1]
    assert ok_row["status"] == "OK" and ok_row["xero_id"] == "id-1" and ok_row["reference"] == "INV-1"
    assert err_row["status"] == "ERROR" and err_row["xero_id"] is None
    assert err_row["reference"] == "INV-2"
    assert err_row["validation_errors"][0]["Message"].startswith("Account code 999")


def test_summarize_document_batch_dry_run_lists_planned_records() -> None:
    request = {"Invoices": [{"InvoiceNumber": "INV-9"}]}
    summary = xero_core.summarize_document_batch("invoice", request, None)
    assert summary["total"] == 1
    assert "succeeded" not in summary
    assert summary["results"][0] == {"index": 0, "reference": "INV-9", "planned": True}


def _http_error(code: int, headers: dict[str, str]):
    import urllib.error
    from email.message import Message

    # Real Xero responses carry case-insensitive headers (http.client.HTTPMessage);
    # use email.message.Message so header_lookup's .get is case-insensitive too.
    msg = Message()
    for key, value in headers.items():
        msg[key] = value
    return urllib.error.HTTPError("https://api.xero.com/api.xro/2.0/Journals", code, "rl", msg, None)


def test_xero_invoice_types_and_daily_email_limit() -> None:
    from unittest.mock import patch
    import urllib.request

    invoices = [{"Type": "ACCREC"}, {"Type": "ACCPAY"}]
    for wrap in (xero_core.wrap_document_payload, xero_core.wrap_document_update_payload):
        for kind in ("invoice", "bill"):
            for payload in (invoices, {"Invoices": invoices}):
                try:
                    wrap(kind, payload)
                except xero_core.XeroCliError as exc:
                    assert "separate requests" in str(exc)
                else:
                    raise AssertionError("Mixed invoice types accepted")
    assert xero_core.wrap_document_update_payload("bill", {"Status": "DRAFT"}) == {"Invoices": [{"Status": "DRAFT"}]}

    request = urllib.request.Request(xero_core.ACCOUNTING_API_BASE + "/Invoices/sample/Email", method="POST")
    with (
        patch.object(xero_core, "acquire_cli_rate_slot"),
        patch.object(xero_core, "observe_cli_rate_headers"),
        patch.object(urllib.request, "urlopen", side_effect=_http_error(429, {"X-Rate-Limit-Problem": "invoice-email"})) as send,
        patch.object(xero_core.time, "sleep") as sleep,
    ):
        try:
            xero_core.http_json(request)
        except xero_core.XeroCliError as exc:
            assert "Invoice email delayed" in str(exc)
        else:
            raise AssertionError("Email limit reported as success")
        send.assert_called_once()
        sleep.assert_not_called()


def test_rate_limit_retry_minute_limit_honours_retry_after() -> None:
    exc = _http_error(429, {"X-Rate-Limit-Problem": "minute", "Retry-After": "7"})
    assert xero_core.rate_limit_retry_delay(exc, attempt=0) == 7.0


def test_rate_limit_retry_backs_off_without_retry_after() -> None:
    exc = _http_error(429, {"X-Rate-Limit-Problem": "appminute"})
    # No Retry-After → exponential backoff 2**attempt, capped at the max delay.
    assert xero_core.rate_limit_retry_delay(exc, attempt=2) == 4.0
    assert xero_core.rate_limit_retry_delay(exc, attempt=20) == xero_core.HTTP_RETRY_MAX_DELAY_SECONDS


def test_rate_limit_retry_daily_limit_never_retries() -> None:
    exc = _http_error(429, {"X-Rate-Limit-Problem": "daylimit", "Retry-After": "5"})
    assert xero_core.rate_limit_retry_delay(exc, attempt=0) is None


def test_rate_limit_retry_non_429_never_retries() -> None:
    exc = _http_error(400, {"Retry-After": "5"})
    assert xero_core.rate_limit_retry_delay(exc, attempt=0) is None


def test_http_json_429_retry_acquires_rate_slot_once_per_logical_request() -> None:
    """A 429 retry honours the server's Retry-After for the SAME logical request, so
    the local day-budget/minute-window must be charged ONCE, not once per attempt."""
    with tempfile.TemporaryDirectory() as temp_dir:
        rate_path = Path(temp_dir) / "cli-rate.json"
        shared_rate_path = Path(temp_dir) / "shared-rate.json"
        original_urlopen = xero_core.urllib.request.urlopen
        original_sleep = xero_core.time.sleep
        calls: list[int] = []

        class FakeOk:
            status = 200
            headers = {"x-minlimit-remaining": "50", "x-daylimit-remaining": "4999"}

            def __enter__(self): return self
            def __exit__(self, *_a): return None
            def read(self): return b'{"Journals":[]}'

        def fake_urlopen(request, timeout=30):
            calls.append(1)
            if len(calls) == 1:
                # First attempt: 429 minute-limit with a Retry-After we won't actually sleep.
                raise _http_error(429, {"X-Rate-Limit-Problem": "minute", "Retry-After": "0"})
            return FakeOk()

        request = xero_core.urllib.request.Request(
            f"{xero_core.ACCOUNTING_API_BASE}/Journals?offset=0",
            headers={"Authorization": "Bearer t", "xero-tenant-id": "tenant-cli"},
            method="GET",
        )
        try:
            with temporary_env(
                ARC_FORGE_XERO_CLI_RATE_LIMIT_STORE=str(rate_path),
                ARC_FORGE_XERO_SHARED_RATE_LIMIT_STORE=str(shared_rate_path),
            ):
                xero_core.urllib.request.urlopen = fake_urlopen
                xero_core.time.sleep = lambda _s: None
                payload = xero_core.http_json(request)
        finally:
            xero_core.urllib.request.urlopen = original_urlopen
            xero_core.time.sleep = original_sleep

        assert payload == {"Journals": []}
        # Two transport attempts (429 then 200), but the rate slot was taken once.
        assert len(calls) == 2, calls
        state = json.loads(rate_path.read_text(encoding="utf-8"))
        tenant = state["tenants"]["tenant-cli"]
        assert tenant["day_count"] == 1, tenant
        assert len(tenant["minute_window"]) == 1, tenant
        shared_state = json.loads(shared_rate_path.read_text(encoding="utf-8"))
        shared_tenant = shared_state["tenants"]["tenant-cli"]
        assert shared_tenant["day_count"] == 1, shared_tenant
        assert len(shared_tenant["minute_window"]) == 1, shared_tenant


def test_fetch_journals_does_not_drop_backdated_in_window_journals() -> None:
    """Pager must not use date-based early-stop: backdated journals with a higher
    JournalNumber (entered later) on a later page must not be silently dropped.

    Scenario: page 1 contains 100 journals all dated 2026-07-01 (after the May
    window). Page 2 contains a single journal dated 2026-05-15 (inside the window)
    with JournalNumber 101 — it was entered late and therefore has a higher number.
    A date-based early-stop on page 1 would drop it; the full-scan must return it.
    """
    page1 = [
        {
            "JournalNumber": i,
            "JournalDate": "/Date(1751328000000+0000)/",  # 2026-07-01 — after window
        }
        for i in range(1, 101)  # exactly 100 entries → triggers next page
    ]
    page2 = [
        {
            "JournalNumber": 101,
            "JournalDate": "/Date(1747267200000+0000)/",  # 2026-05-15 — inside window
        }
    ]

    calls: list[str] = []
    original_http_get_json = xero_core.http_get_json

    def fake_http_get_json(url: str, headers: dict) -> dict:
        calls.append(url)
        if "offset=0" in url:
            return {"Journals": page1}
        return {"Journals": page2}

    try:
        xero_core.http_get_json = fake_http_get_json
        result = xero_core.fetch_journals(
            {"access_token": "tok", "active_tenant_id": "t1"},
            "t1",
            to_date="2026-05-31",
        )
    finally:
        xero_core.http_get_json = original_http_get_json

    # Must have fetched both pages.
    assert len(calls) == 2, f"expected 2 page fetches, got {len(calls)}: {calls}"
    # The backdated in-window journal (JournalNumber 101) must be in the result.
    assert len(result) == 101, f"expected 101 journals, got {len(result)}"
    late_journal = next(j for j in result if j["JournalNumber"] == 101)
    assert late_journal["JournalDate"] == "/Date(1747267200000+0000)/"


def test_normalize_payments_maps_fields_and_drops_deleted() -> None:
    """normalize_payments flattens /Payments to the operating-model schema, keeps
    amounts positive with ACCREC/ACCPAY direction, and drops DELETED payments."""
    payments = [
        {
            "Date": "/Date(1747267200000+0000)/",  # 2025-05-15
            "PaymentID": "p-1",
            "PaymentType": "ACCRECPAYMENT",
            "Status": "AUTHORISED",
            "Amount": 1234.5,
            "Invoice": {
                "InvoiceID": "inv-1",
                "InvoiceNumber": "INV-001",
                "Contact": {"Name": "Acme Dental", "ContactID": "c-1"},
            },
            "Account": {"Code": "090", "Name": "Business Bank"},
        },
        {
            "Date": "/Date(1747267200000+0000)/",
            "PaymentID": "p-del",
            "PaymentType": "ACCPAYPAYMENT",
            "Status": "DELETED",
            "Amount": 50,
            "Invoice": {"InvoiceNumber": "BILL-9", "Contact": {"Name": "Supplier"}},
        },
    ]
    rows = xero_core.xero_exports.normalize_payments(payments, exported_at="2026-06-16")
    assert len(rows) == 1, "DELETED payment must be dropped"
    row = rows[0]
    assert list(row.keys()) == xero_core.xero_exports.PAYMENT_FIELDS
    assert row["payment_date"] == "2025-05-15"
    assert row["source_type"] == "ACCREC"
    assert row["source_id"] == "p-1"
    assert row["amount"] == "1234.50"
    assert row["contact_name"] == "Acme Dental"
    assert row["invoice_number"] == "INV-001"
    assert row["account_name"] == "Business Bank"


def test_normalize_payments_date_window_filters() -> None:
    """The optional date window filters on payment date inclusively."""
    payment = {
        "Date": "/Date(1747267200000+0000)/",  # 2025-05-15
        "PaymentID": "p-1",
        "PaymentType": "ACCRECPAYMENT",
        "Status": "AUTHORISED",
        "Amount": 10,
        "Invoice": {"Contact": {"Name": "X"}},
    }
    inside = xero_core.xero_exports.normalize_payments([payment], from_date="2025-05-01", to_date="2025-05-31")
    outside = xero_core.xero_exports.normalize_payments([payment], from_date="2025-06-01", to_date="2025-06-30")
    assert len(inside) == 1 and len(outside) == 0


def test_fetch_payments_pages_and_builds_date_where() -> None:
    """fetch_payments pages through /Payments (100/page) and builds an inclusive
    DateTime where-filter; a partial final page stops pagination."""
    page1 = [{"PaymentID": str(i), "Status": "AUTHORISED"} for i in range(100)]
    page2 = [{"PaymentID": "100", "Status": "AUTHORISED"}]
    calls: list[str] = []
    original = xero_core.http_get_json

    def fake_http_get_json(url: str, headers: dict) -> dict:
        calls.append(url)
        return {"Payments": page1 if "page=1" in url else page2}

    try:
        xero_core.http_get_json = fake_http_get_json
        result = xero_core.fetch_payments(
            {"access_token": "tok", "active_tenant_id": "t1"},
            "t1",
            from_date="2026-05-01",
            to_date="2026-05-31",
        )
    finally:
        xero_core.http_get_json = original

    assert len(result) == 101, f"expected 101 payments across 2 pages, got {len(result)}"
    assert len(calls) == 2
    # where-filter encodes both bounds as DateTime (URL-encoded).
    assert "DateTime" in urllib.parse.unquote(calls[0])
    assert "Date%3E%3D" in calls[0] or "Date>=" in urllib.parse.unquote(calls[0])


def test_aged_bucket_and_days_overdue() -> None:
    """Aging boundaries: not-overdue → current, 1-30 → one_month, 31-60 →
    two_months, 61+ → three_months_or_more; unparseable due date → None."""
    xe = xero_core.xero_exports
    assert xe._age_bucket(None) == "current"
    assert xe._age_bucket(0) == "current"
    assert xe._age_bucket(-5) == "current"
    assert xe._age_bucket(1) == "one_month"
    assert xe._age_bucket(30) == "one_month"
    assert xe._age_bucket(31) == "two_months"
    assert xe._age_bucket(60) == "two_months"
    assert xe._age_bucket(61) == "three_months_or_more"
    assert xe._days_overdue("2026-06-16", "2026-06-01") == 15
    assert xe._days_overdue("2026-06-16", "2026-07-01") == -15
    assert xe._days_overdue("2026-06-16", "not-a-date") is None


def _utc_ms(year: int, month: int, day: int) -> int:
    from datetime import datetime, timezone

    return int(datetime(year, month, day, tzinfo=timezone.utc).timestamp() * 1000)


def test_normalize_aged_receivables_fields_and_bucket_sum() -> None:
    """receivable kind uses invoice_number/invoice_date, drops zero-balance rows,
    places the full amount in the matching bucket, and amount_due == bucket sum."""
    from decimal import Decimal

    invoices = [
        {
            "InvoiceNumber": "INV-1",
            "AmountDue": 100,
            "Date": f"/Date({_utc_ms(2026, 5, 1)}+0000)/",
            "DueDate": f"/Date({_utc_ms(2026, 5, 15)}+0000)/",  # 32 days overdue at as_at
            "Contact": {"Name": "Acme Dental"},
        },
        {
            "InvoiceNumber": "INV-2",
            "AmountDue": 0,  # dropped
            "DueDate": f"/Date({_utc_ms(2026, 7, 1)}+0000)/",
            "Contact": {"Name": "Zero Co"},
        },
    ]
    rows = xero_core.xero_exports.normalize_aged_invoices(
        invoices, as_at_date="2026-06-16", kind="receivable", exported_at="2026-06-16"
    )
    assert len(rows) == 1, "zero-balance invoice must be dropped"
    row = rows[0]
    assert list(row.keys()) == xero_core.xero_exports.AGED_RECEIVABLE_FIELDS
    assert row["invoice_number"] == "INV-1"
    assert row["invoice_date"] == "2026-05-01"
    assert row["two_months"] == "100.00" and row["one_month"] == "0.00"
    bucket_sum = sum(
        Decimal(row[key]) for key in ("current", "one_month", "two_months", "three_months_or_more")
    )
    assert Decimal(row["amount_due"]) == bucket_sum


def test_normalize_aged_payables_uses_bill_field_names() -> None:
    """payable kind uses bill_number/bill_date; a missing due date → current."""
    invoices = [{"InvoiceNumber": "BILL-1", "AmountDue": 50, "DueDate": "", "Contact": {"Name": "Supplier"}}]
    rows = xero_core.xero_exports.normalize_aged_invoices(invoices, as_at_date="2026-06-16", kind="payable")
    assert list(rows[0].keys()) == xero_core.xero_exports.AGED_PAYABLE_FIELDS
    assert rows[0]["bill_number"] == "BILL-1"
    assert rows[0]["current"] == "50.00"


def test_changes_page_sends_if_modified_since_and_hashes_each_record() -> None:
    seen: list[tuple[str, dict[str, str]]] = []
    page = [
        {"InvoiceID": f"inv-{i}", "Type": "ACCREC", "UpdatedDateUTC": f"/Date({1794540000000 + i * 1000}+0000)/", "Total": i}
        for i in range(100)
    ]
    original = xero_core.http_get_json
    try:
        xero_core.http_get_json = lambda url, headers: (seen.append((url, headers)), {"Invoices": page})[1]
        result = xero_core.changes_page({"Authorization": "Bearer t"}, "invoices", "2026-11-13T05:00:00Z", 2)
    finally:
        xero_core.http_get_json = original
    url, headers = seen[0]
    query = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
    assert url.startswith(xero_core.ACCOUNTING_API_BASE + "/Invoices?")
    assert query == {"page": ["2"], "order": ["UpdatedDateUTC ASC"], "where": ['Type=="ACCREC"']}
    assert headers["If-Modified-Since"] == "2026-11-13T05:00:00"
    assert result["count"] == 100 and result["next_page"] == 3
    assert result["records"][0]["id"] == "inv-0"
    assert result["records"][0]["updated_at"] == "2026-11-13T03:20:00.000Z"
    assert result["newest_updated_at"] == "2026-11-13T03:21:39.000Z"
    same = json.dumps(page[0], sort_keys=True, separators=(",", ":"))
    import hashlib
    assert result["records"][0]["sha256"] == hashlib.sha256(same.encode()).hexdigest()


def test_changes_page_treats_not_modified_as_an_empty_last_page() -> None:
    original = xero_core.http_get_json
    def not_modified(url, headers):
        raise xero_core.XeroCliError("Xero HTTP 304: ")
    try:
        xero_core.http_get_json = not_modified
        result = xero_core.changes_page({}, "bills", "2026-11-13T05:00:00Z", 1)
    finally:
        xero_core.http_get_json = original
    assert result["count"] == 0 and result["next_page"] is None and result["records"] == []


def test_changes_page_bubbles_other_errors() -> None:
    original = xero_core.http_get_json
    def fail(url, headers):
        raise xero_core.XeroCliError("Xero HTTP 401: unauthorised")
    try:
        xero_core.http_get_json = fail
        try:
            xero_core.changes_page({}, "payments", "", 1)
        except xero_core.XeroCliError as exc:
            assert "401" in str(exc)
        else:
            raise AssertionError("a 401 was swallowed")
    finally:
        xero_core.http_get_json = original


if __name__ == "__main__":
    test_summarize_document_batch_reports_per_element_outcomes()
    test_summarize_document_batch_dry_run_lists_planned_records()
    test_xero_invoice_types_and_daily_email_limit()
    test_rate_limit_retry_minute_limit_honours_retry_after()
    test_rate_limit_retry_backs_off_without_retry_after()
    test_rate_limit_retry_daily_limit_never_retries()
    test_rate_limit_retry_non_429_never_retries()
    test_pkce_challenge_is_deterministic_and_urlsafe()
    test_resolve_scope_collapses_whitespace()
    test_resolve_scope_accepts_unknown_but_wellformed_scope()
    test_resolve_scope_rejects_malformed_token()
    test_resolve_scope_default_is_valid()
    test_scope_bundles_define_payroll_read_and_core_accounting()
    test_resolve_scope_with_bundles_unions_granted_and_bundle()
    test_resolve_scope_with_bundles_preserves_offcatalogue_grant()
    test_resolve_scope_with_bundles_scope_is_escape_hatch()
    test_resolve_scope_with_bundles_rejects_unknown_bundle()
    test_journals_read_not_in_default_scope()
    test_core_accounting_bundle_does_not_contain_journals_read()
    test_journals_broad_bundle_exists_and_contains_exactly_journals_read()
    test_resolve_scope_with_bundles_journals_broad_adds_journals_read()
    test_journals_read_still_in_known_scopes()
    test_auth_login_pkce_flow_stores_tokens_and_active_tenant()
    test_resolve_redirect_uri_prefers_explicit_then_env_then_https_config()
    test_token_store_redacts_and_writes_0600()
    test_token_store_loads_plaintext_and_migrates_on_save()
    test_token_store_writes_0600_backup_before_rotation()
    test_auth_migrate_store_cli_rewrites_plaintext_store()
    test_auth_status_and_tenant_use_cli()
    test_auth_token_outputs_valid_cached_token_for_local_wrapper()
    test_ensure_access_token_returns_cached_token_under_store_guard_without_refresh()
    test_ensure_access_token_refreshes_expired_token_under_store_guard()
    test_refresh_id_token_is_verified_before_persistence()
    test_auth_token_refreshes_expired_token_and_persists_rotation()
    test_auth_app_config_reports_public_pkce_requirements_without_secrets()
    test_auth_app_config_strict_fails_without_client_id()
    test_auth_app_config_can_use_public_oauth_config_file()
    test_auth_configure_app_writes_private_public_oauth_config()
    test_auth_configure_app_stores_gateway_redirect_for_login()
    test_plugin_installer_dry_run_lists_core_no_login_steps()
    test_plugin_installer_rejects_package_client_id()
    test_plugin_installer_client_id_only_writes_private_public_oauth_config()
    test_validate_xero_release_readiness_refuses_bundled_oauth_app()
    test_rate_status_reports_missing_or_existing_snapshot()
    test_rate_unblock_day_limit_writes_explicit_override()
    test_cli_rate_governor_records_accounting_api_calls()
    test_cli_rate_governor_ignores_non_accounting_api_calls()
    test_cli_rate_governor_blocks_tenant_minute_exhaustion()
    test_cli_rate_governor_blocks_app_minute_exhaustion()
    test_cli_rate_governor_opens_circuit_on_xero_daylimit_pressure()
    test_rate_status_redacts_included_cli_rate_state()
    test_doctor_reports_ready_local_state_without_network()
    test_doctor_strict_blocks_missing_auth_state()
    test_finance_rules_init_validate_parse_and_map_cli()
    test_finance_rules_template_includes_generic_bookkeeping_conventions()
    test_finance_rules_upsert_mapping_cli_creates_and_updates()
    test_audit_dry_run_applies_generic_convention_review_rules()
    test_audit_dry_run_detects_duplicates_and_missing_mappings()
    test_audit_dry_run_reports_ambiguous_duplicates_and_ignores_non_exact_matches()
    test_audit_dry_run_builds_bounded_batch_plan_for_ready_candidates()
    test_live_check_query_builds_targeted_where_clauses()
    test_audit_apply_report_records_redacted_ledger_entry()
    test_snapshots_list_reports_local_reference_snapshots()
    test_smoke_accounts_uses_selected_tenant_and_caps_output()
    test_reports_get_builds_expected_endpoint_and_query()
    test_report_kinds_cover_required_read_only_reports()
    test_evidence_history_add_note_uses_allowlisted_endpoint()
    test_evidence_attachment_upload_sends_raw_bytes_and_safe_filename()
    test_documents_create_dry_run_wraps_invoice_defaults_without_network()
    test_documents_create_apply_posts_bill_and_records_apply_report()
    test_documents_create_apply_requires_preflight_or_explicit_override()
    test_documents_create_apply_accepts_matching_dry_run_preflight_report()
    test_documents_update_dry_run_status_without_network()
    test_documents_update_apply_posts_quote_status_and_records_apply_report()
    test_documents_action_online_url_dry_run_without_network()
    test_documents_action_online_url_apply_gets_endpoint_and_records_apply_report()
    test_documents_action_email_apply_posts_empty_body_and_records_apply_report()
    test_document_kinds_cover_core_accounting_documents()
    test_reference_upsert_contact_dry_run_wraps_payload_without_network()
    test_reference_upsert_item_apply_posts_and_records_apply_report()
    test_reference_kinds_cover_api_master_data_helpers()
    test_reference_upsert_tracking_option_apply_posts_nested_endpoint_and_records_apply_report()
    test_prework_create_dry_run_wraps_payload_without_network()
    test_prework_create_apply_posts_and_records_apply_report()
    test_prework_batch_payment_dry_run_and_apply_shape()
    test_prework_kinds_cover_reconciliation_api_prework()
    test_operation_lock_acquire_queue_release_and_status_cli()
    test_operation_lock_prunes_expired_current_lease()
    test_official_mcp_client_patch_injects_local_token_provider()
    test_official_mcp_client_patch_upgrades_local_token_only_patch()
    test_official_mcp_client_patch_upgrades_existing_governor_patch()
    test_mcp_print_config_supports_harness_shapes()
    test_mcp_print_config_uses_local_wrappers_without_developer_credentials()
    test_plugin_mcp_json_resolves_repo_local_entrypoints_without_developer_credentials()
    test_mcp_status_reports_missing_cache_without_network()
    test_mcp_status_reports_patched_cached_package()
    test_mcp_surface_inventory_maps_official_and_local_companion_coverage()
    test_mcp_protocol_helpers_extract_tools_and_required_names()
    test_mcp_live_smoke_helpers_summarize_tool_calls_without_secret_leakage()
    test_plugin_mcp_catalog_and_protocol_handlers()
    test_plugin_mcp_builds_cli_commands_with_temp_payloads()
    test_command_bills_inbox_lists_draft_accpay()
    test_smoke_runner_local_plan_records_required_steps()
    test_validate_xero_readiness_separates_local_and_auth_state()
    test_validate_xero_architecture_coverage_maps_target_surfaces()
    test_validate_xero_live_api_delegates_to_smoke_runner_explicitly()
    test_smoke_runner_live_api_plan_is_explicit()
    test_evidence_xero_object_iso_date_parses_both_formats()
    test_xero_iso_date_from_value_handles_ms_and_iso()
    test_org_lock_date_parses_ms_format_and_picks_later()
    test_org_lock_date_rejects_dotnet_minvalue_sentinel()
    test_org_lock_date_drives_is_frozen_end_to_end()
    test_load_org_snapshot_and_singleton_shape()
    test_find_contact_in_snapshot_by_id_and_name()
    test_contacts_snapshot_kind_is_paged_for_full_detail()
    test_org_snapshot_fetched_at_reads_epoch()
    test_resolve_org_and_lock_date_stale_snapshot_warns()
    test_resolve_org_and_lock_date_prefer_live_uses_live_lock()
    test_resolve_org_and_lock_date_prefer_live_falls_back_to_snapshot()
    test_resolve_org_and_lock_date_default_snapshot_first_no_network()
    test_frozen_boundary_source_names_winning_signal()
    test_evidence_document_status_from_payload()
    test_evidence_manifest_loads_and_validates()
    test_evidence_authorise_gate_skips_non_authorising()
    # Payroll API URL recognition tests
    test_is_xero_api_url_accounting_returns_true()
    test_is_xero_api_url_payroll_returns_true()
    test_is_xero_api_url_unrelated_returns_false()
    test_is_accounting_api_url_still_works_for_accounting()
    test_is_accounting_api_url_returns_false_for_payroll()
    test_payroll_api_base_constant_is_correct()
    test_http_json_429_retry_acquires_rate_slot_once_per_logical_request()
    test_fetch_journals_does_not_drop_backdated_in_window_journals()
    test_normalize_payments_maps_fields_and_drops_deleted()
    test_normalize_payments_date_window_filters()
    test_fetch_payments_pages_and_builds_date_where()
    test_aged_bucket_and_days_overdue()
    test_normalize_aged_receivables_fields_and_bucket_sum()
    test_normalize_aged_payables_uses_bill_field_names()
    test_changes_page_sends_if_modified_since_and_hashes_each_record()
    test_changes_page_treats_not_modified_as_an_empty_last_page()
    test_changes_page_bubbles_other_errors()
    print("xero core tests passed.")
