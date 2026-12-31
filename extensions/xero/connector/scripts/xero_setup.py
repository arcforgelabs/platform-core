"""Operator-only, PKCE enrolment for the OpenClaw settings page."""
import json
import os
from pathlib import Path
import re
import sys
import urllib.parse

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import xero_core as core


SCOPES = ("openid profile email offline_access accounting.settings.read accounting.invoices.read "
          "accounting.contacts.read accounting.banktransactions.read accounting.payments.read")
REPORTS = "accounting.reports.profitandloss.read accounting.reports.balancesheet.read accounting.reports.aged.read"
ATTACHMENTS = "accounting.attachments.read"


# Freeze the page's grant sets independently of future CLI defaults.
READ = (SCOPES + " " + REPORTS + " " + ATTACHMENTS +
        " accounting.manualjournals.read accounting.reports.trialbalance.read accounting.budgets.read")
FULL = (READ + " accounting.settings accounting.invoices accounting.contacts accounting.banktransactions"
        " accounting.payments accounting.manualjournals accounting.attachments")
LEVELS = {"basic": SCOPES, "read": READ, "full": FULL}


class SetupError(Exception):
    pass


def emit(**message):
    print(json.dumps(message), flush=True)


def verify_grant(tokens, requested, *, stored=False):
    scope = tokens.get("scope")
    if scope is None:
        # Xero can omit scope from the token response. Only read the scope
        # claim after verifying the returned JWT against Xero's signing keys.
        try:
            parts = tokens["access_token"].split(".")
            header = json.loads(core._decode_b64url(parts[0]))
            if len(parts) != 3 or header.get("alg") != "RS256":
                raise SetupError("scope")
            core._verify_xero_id_token_signature(parts, header)
            claims = json.loads(core._decode_b64url(parts[1]))
            if claims.get("iss") != core.XERO_OIDC_ISSUER:
                raise SetupError("scope")
            scope = claims.get("scope")
        except (KeyError, ValueError, AttributeError, core.XeroCliError) as exc:
            raise SetupError("scope") from exc
    if isinstance(scope, list) and all(isinstance(item, str) for item in scope):
        scope = " ".join(scope)
    granted = set(scope.split()) if isinstance(scope, str) else set()
    expected = set(requested.split())
    required = {item for item in expected if item.startswith("accounting.")}
    if stored:
        required = {"accounting.settings.read"}
    if not required <= granted or granted - expected or not tokens.get("refresh_token"):
        raise SetupError("scope")
    tokens["scope"] = " ".join(sorted(granted))


def check_organisation(tokens, tenant):
    response = core.http_get_json(core.ACCOUNTING_API_BASE + "/Organisation", core.accounting_headers(tokens, tenant))
    rows = response.get("Organisations", [])
    if len(rows) != 1 or rows[0].get("OrganisationID", "").lower() != tenant.lower():
        raise SetupError("organisation")
    return rows[0].get("Name") or "Xero organisation"


def ensure_available(store, email, client):
    if store.path.exists():
        raise SetupError("existing")
    configured, _ = core.resolve_client_id_info()
    if configured and configured != client:
        raise SetupError("client")
    emails = core.approved_email_allowlist_path()
    if emails.exists() or os.environ.get("ARC_FORGE_XERO_APPROVED_EMAILS_FILE"):
        if email not in core.load_approved_email_allowlist():
            raise SetupError("email")


def access_level(payload):
    # Recognise older page grants, including either optional read group.
    for level, scopes in LEVELS.items():
        try:
            verify_grant(payload, scopes)
            return level
        except SetupError:
            continue
    try:
        verify_grant(payload, READ, stored=True)
        return "custom"
    except SetupError as exc:
        raise SetupError("existing") from exc


def current_connection(store, redirect):
    payload = store.load()
    core.assert_stored_identity_is_approved(payload)
    tenant = core.resolve_tenant_id(payload)
    configured, _ = core.resolve_client_id_info()
    if not configured or payload.get("client_id") != configured:
        raise SetupError("client")
    app = json.loads(core.public_oauth_config_paths()[0].read_text(encoding="utf-8"))
    if app.get("client_id") != configured or redirect not in app.get("redirect_uris", []):
        raise SetupError("client")
    if [row.get("tenantId") for row in payload["tenants"]] != [tenant]:
        raise SetupError("one")
    return payload


def connect(store, client, email, redirect, *, reports=False, attachments=False, level="basic", upgrade=False, auto_connect=False):
    if level not in LEVELS:
        raise SetupError("input")
    scopes = LEVELS[level]
    if level == "basic":
        if reports is True:
            scopes += " " + REPORTS
        if attachments is True:
            scopes += " " + ATTACHMENTS
    if upgrade:
        original = current_connection(store, redirect)
        access_level(original)
        if not set(original["scope"].split()) <= set(scopes.split()):
            raise SetupError("scope")
        client, email = original["client_id"], original["xero_user_email"]
    if not (re.fullmatch(r"[A-Fa-f0-9]{32}", client) and
            re.fullmatch(r"[^#\s@]+@[^#\s@]+", email) and
            re.fullmatch(r"https://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?/xero/oauth/callback", redirect)):
        raise SetupError("input")
    if not upgrade:
        ensure_available(store, email, client)
    state, verifier = core.create_state(), core.create_code_verifier()
    query = urllib.parse.urlencode(dict(response_type="code", client_id=client, redirect_uri=redirect,
                                      scope=scopes, state=state, code_challenge_method="S256",
                                      code_challenge=core.create_code_challenge(verifier)))
    core.write_oauth_expect(state)
    try:
        emit(state="waiting", url=core.AUTHORIZE_URL + "?" + query)
        result = core.wait_for_callback(0, 600, state=state, listen=False)
    finally:
        core.consume_oauth_pending(state)
    if result.get("state") != state or result.get("error") or not result.get("code"):
        raise SetupError("denied")
    response = core.exchange_authorization_code(client_id=client, code=result["code"],
                                                redirect_uri=redirect, code_verifier=verifier)
    claims = core.decode_xero_id_token_claims(response.get("id_token", ""), client_id=client)
    if claims["email"] != email:
        raise SetupError("email")
    verify_grant(response, scopes)
    tokens = core.merge_token_response({}, response, client_id=client)
    tenants = core.fetch_connections(tokens["access_token"])
    if len(tenants) != 1 or not tenants[0].get("tenantId"):
        raise SetupError("one")
    tenant = tenants[0]["tenantId"]
    if upgrade and tenant != original["active_tenant_id"]:
        raise SetupError("organisation")
    name = check_organisation(tokens, tenant)
    granted = access_level(tokens)
    if auto_connect:
        if granted != level:
            raise SetupError("scope")
    else:
        # Older clients still promise a separate confirmation before saving.
        confirmation = core.create_state()
        emit(state="confirm", organisation=name, confirmation=confirmation, level=granted)
        if sys.stdin.readline().strip() != confirmation:
            raise SetupError("denied")
    tokens.update(xero_user_email=email, tenants=tenants, active_tenant_id=tenant)
    with core.xero_operation_lock.state_guard(store.path):
        if upgrade:
            current = current_connection(store, redirect)
            access_level(current)
            if current != original:
                raise SetupError("changed")
            store.save(tokens)
            emit(state="ready", organisation=name, level=granted)
            return
        ensure_available(store, email, client)
        created = []

        def create(path, content):
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with path.open("x", encoding="utf-8") as out:
                created.append((path, os.fstat(out.fileno()), content))
                out.write(content)

        try:
            if not core.resolve_client_id_info()[0]:
                config = dict(schema_version=1, provider="xero", app_owner="customer", client_id=client,
                              redirect_uris=core.configured_redirect_uris(core.DEFAULT_CALLBACK_PORT, redirect),
                              client_secret_required=False)
                create(core.public_oauth_config_paths()[0], json.dumps(config, indent=2) + "\n")
            emails = core.approved_email_allowlist_path()
            if not emails.exists():
                create(emails, email + "\n")
            store.save(tokens)
        except Exception:
            if not store.path.exists():
                for path, original, content in reversed(created):
                    try:
                        if os.path.samestat(original, path.lstat()) and path.read_text(encoding="utf-8") == content:
                            path.unlink()
                    except OSError:
                        pass
            raise
    emit(state="ready", organisation=name, level=granted)


def main():
    os.umask(0o077)
    core.xero_single_connection.assert_single_connection()
    request = json.loads(sys.stdin.readline())
    store = core.TokenStore(core.token_store_path())
    if core.Fernet is None or store.mode() != "encrypted":
        raise SetupError("encryption")
    if request["action"] == "check":
        if not store.path.exists():
            emit(state="empty")
            return
        payload = store.load()
        try:
            access_level(payload)
        except SetupError:
            emit(state="existing")
            return
        tenant = core.resolve_tenant_id(payload)
        try:
            tokens = core.ensure_access_token(store)
            level = access_level(tokens)
            if core.resolve_tenant_id(tokens) != tenant:
                raise SetupError("organisation")
            name = check_organisation(tokens, tenant)
        except (core.XeroCliError, OSError):
            # A second Xero login may have revoked the saved refresh token.
            # Only offer recovery for a locally verified app, login and pin.
            saved = current_connection(store, request.get("redirect", ""))
            emit(state="retry", level=access_level(saved))
            return
        emit(state="ready", organisation=name, level=level)
    elif request["action"] == "upgrade":
        connect(store, None, None, request["redirect"], level=request["level"], upgrade=True,
                auto_connect=request.get("autoConnect") is True)
    elif request["action"] == "start":
        connect(store, request["client"], request["email"].strip().casefold(), request["redirect"],
                reports=request.get("reports"), attachments=request.get("attachments"), level=request.get("level", "basic"),
                auto_connect=request.get("autoConnect") is True)


if __name__ == "__main__":
    try:
        main()
    except SetupError as exc:
        emit(state="error", reason=str(exc))
    except Exception:
        # Never send an upstream response, login code or local path to the UI.
        emit(state="error", reason="failed")
