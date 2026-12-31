#!/usr/bin/env python3
"""Tests for Phase 3-4 billing-core helpers in xero_core.py.

Covers the safety-critical batch-pay preflight, the unmatched-payment alert
helper, the ingestion metadata strip, and `org validate` (which must catch
unknown account codes / tax types against the org's snapshots).

Self-contained __main__ runner like the sibling test files. No network: the
pure helpers are called directly, and `org validate` reads only local files.
"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_core.py"
RULES_MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_finance_rules.py"
INGESTION_MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_ingestion.py"
CLI = ROOT / "extensions" / "xero" / "connector" / "cli" / "xero"
sys.path.insert(0, str(MODULE_PATH.parent))

# Keep the suite independent of the dev machine (see test_xero_core.py).
import xero_single_connection  # noqa: E402

xero_single_connection.RETIRED_REGISTRY = Path(tempfile.mkdtemp(prefix="xero-billing-tests-")) / "absent-registry.json"

rules_spec = importlib.util.spec_from_file_location("xero_finance_rules", RULES_MODULE_PATH)
assert rules_spec and rules_spec.loader
xero_finance_rules = importlib.util.module_from_spec(rules_spec)
sys.modules["xero_finance_rules"] = xero_finance_rules
rules_spec.loader.exec_module(xero_finance_rules)

ing_spec = importlib.util.spec_from_file_location("xero_ingestion", INGESTION_MODULE_PATH)
assert ing_spec and ing_spec.loader
xero_ingestion = importlib.util.module_from_spec(ing_spec)
sys.modules["xero_ingestion"] = xero_ingestion
ing_spec.loader.exec_module(xero_ingestion)

spec = importlib.util.spec_from_file_location("xero_core", MODULE_PATH)
assert spec and spec.loader
xero_core = importlib.util.module_from_spec(spec)
sys.modules["xero_core"] = xero_core
spec.loader.exec_module(xero_core)


UUID_A = "11111111-2222-3333-4444-555555555555"
UUID_B = "66666666-7777-8888-9999-aaaaaaaaaaaa"
BANK_UUID = "abcdef01-2345-6789-abcd-ef0123456789"


def run_cli(*args: str, store: Path) -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "XERO_TOKEN_STORE": str(store)}
    return subprocess.run(
        [str(CLI), *args],
        cwd=ROOT,
        env=env,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )


# ---------------------------------------------------------------------------
# _preflight_batch_payment_payload — the constraint enforcement
# ---------------------------------------------------------------------------


def _preflight(items: list[dict], **kw):
    defaults = dict(bank_account_id=BANK_UUID, payment_date="2026-06-10", reference="June batch")
    defaults.update(kw)
    return xero_core._preflight_batch_payment_payload(items, **defaults)


def test_batch_preflight_accepts_valid_two_bill_batch() -> None:
    wrapped, validated = _preflight(
        [
            {"invoice_id": UUID_A, "amount": 100.0},
            {"invoice_id": UUID_B, "amount": 220.50},
        ]
    )
    assert "BatchPayments" in wrapped
    assert len(wrapped["BatchPayments"]) == 1
    batch = wrapped["BatchPayments"][0]
    assert batch["Account"] == {"AccountID": BANK_UUID}
    assert batch["Date"] == "2026-06-10"
    assert batch["Reference"] == "June batch"
    assert len(batch["Payments"]) == 2
    assert batch["Payments"][0] == {"Invoice": {"InvoiceID": UUID_A}, "Amount": 100.0}
    assert batch["Payments"][1] == {"Invoice": {"InvoiceID": UUID_B}, "Amount": 220.50}
    assert len(validated) == 2


def test_batch_preflight_rejects_empty() -> None:
    try:
        _preflight([])
    except xero_core.XeroCliError:
        return
    raise AssertionError("expected XeroCliError for empty payment list")


def test_batch_preflight_rejects_non_uuid_invoice_id() -> None:
    try:
        _preflight([{"invoice_id": "INV-001", "amount": 100.0}])
    except xero_core.XeroCliError as exc:
        assert "UUID" in str(exc)
        return
    raise AssertionError("expected XeroCliError for non-UUID invoice_id")


def test_batch_preflight_rejects_missing_invoice_id() -> None:
    try:
        _preflight([{"amount": 100.0}])
    except xero_core.XeroCliError as exc:
        assert "invoice_id" in str(exc)
        return
    raise AssertionError("expected XeroCliError for missing invoice_id")


def test_batch_preflight_rejects_zero_amount() -> None:
    try:
        _preflight([{"invoice_id": UUID_A, "amount": 0}])
    except xero_core.XeroCliError as exc:
        assert "amount" in str(exc)
        return
    raise AssertionError("expected XeroCliError for zero amount")


def test_batch_preflight_rejects_negative_amount() -> None:
    try:
        _preflight([{"invoice_id": UUID_A, "amount": -50.0}])
    except xero_core.XeroCliError as exc:
        assert "amount" in str(exc)
        return
    raise AssertionError("expected XeroCliError for negative amount")


def test_batch_preflight_rejects_currency_rate() -> None:
    try:
        _preflight([{"invoice_id": UUID_A, "amount": 100.0, "currency_rate": 1.5}])
    except xero_core.XeroCliError as exc:
        assert "currency_rate" in str(exc) or "base-currency" in str(exc)
        return
    raise AssertionError("expected XeroCliError for currency_rate (base-currency only)")


def test_batch_preflight_rejects_non_accpay_type() -> None:
    try:
        _preflight([{"invoice_id": UUID_A, "amount": 100.0, "type": "ACCREC"}])
    except xero_core.XeroCliError as exc:
        assert "ACCPAY" in str(exc)
        return
    raise AssertionError("expected XeroCliError for non-ACCPAY type")


def test_batch_preflight_allows_explicit_accpay_type() -> None:
    wrapped, validated = _preflight([{"invoice_id": UUID_A, "amount": 100.0, "type": "ACCPAY"}])
    assert len(validated) == 1


def test_batch_preflight_no_reference_omits_field() -> None:
    wrapped, _ = _preflight([{"invoice_id": UUID_A, "amount": 100.0}], reference=None)
    assert "Reference" not in wrapped["BatchPayments"][0]


# ---------------------------------------------------------------------------
# build_unmatched_payment_alerts — client-side ACCPAY filter + UTC dates
# ---------------------------------------------------------------------------

# Fixed "now" = 2026-06-10 UTC midnight for deterministic day math.
import calendar  # noqa: E402

NOW_TS = float(calendar.timegm((2026, 6, 10, 0, 0, 0, 0, 0, 0)))


def test_unmatched_alert_flags_old_accpay_payment() -> None:
    payments = [
        {
            "PaymentID": "p1",
            "Amount": 100.0,
            "DateString": "2026-05-01",  # >5 days old
            "Reference": "PAY-1",
            "Invoice": {"InvoiceID": UUID_A, "Type": "ACCPAY"},
        }
    ]
    result = xero_core.build_unmatched_payment_alerts(payments, alert_days=5, now_ts=NOW_TS)
    alerts = result["alerts"]
    assert len(alerts) == 1
    assert alerts[0]["payment_id"] == "p1"
    assert alerts[0]["invoice_id"] == UUID_A
    assert alerts[0]["days_old"] >= 5


def test_unmatched_alert_skips_recent_payment() -> None:
    payments = [
        {
            "PaymentID": "p2",
            "Amount": 100.0,
            "DateString": "2026-06-09",  # 1 day old, under 5-day threshold
            "Invoice": {"InvoiceID": UUID_A, "Type": "ACCPAY"},
        }
    ]
    result = xero_core.build_unmatched_payment_alerts(payments, alert_days=5, now_ts=NOW_TS)
    assert result["alerts"] == []


def test_unmatched_alert_skips_non_accpay() -> None:
    payments = [
        {
            "PaymentID": "p3",
            "Amount": 100.0,
            "DateString": "2026-05-01",
            "Invoice": {"InvoiceID": UUID_A, "Type": "ACCREC"},  # not a bill
        }
    ]
    result = xero_core.build_unmatched_payment_alerts(payments, alert_days=5, now_ts=NOW_TS)
    assert result["alerts"] == []


def test_unmatched_alert_skips_payment_without_invoice() -> None:
    payments = [{"PaymentID": "p4", "Amount": 100.0, "DateString": "2026-05-01"}]
    result = xero_core.build_unmatched_payment_alerts(payments, alert_days=5, now_ts=NOW_TS)
    assert result["alerts"] == []


def test_unmatched_alert_utc_no_local_skew() -> None:
    # A payment dated exactly alert_days before "now" sits on the boundary;
    # with UTC math it should NOT be flagged (pmt_ts == cutoff_ts → not < cutoff).
    payments = [
        {
            "PaymentID": "p5",
            "Amount": 1.0,
            "DateString": "2026-06-05",  # exactly 5 days before 2026-06-10
            "Invoice": {"InvoiceID": UUID_A, "Type": "ACCPAY"},
        }
    ]
    result = xero_core.build_unmatched_payment_alerts(payments, alert_days=5, now_ts=NOW_TS)
    assert result["alerts"] == []  # boundary day not flagged regardless of local tz


# ---------------------------------------------------------------------------
# strip_ingestion_metadata
# ---------------------------------------------------------------------------


def test_strip_ingestion_metadata_removes_underscore_keys() -> None:
    candidate = {
        "Type": "ACCPAY",
        "Contact": {"Name": "X"},
        "_source_file": "/tmp/x.pdf",
        "_ingestion_note": "renewal",
    }
    cleaned = xero_ingestion.strip_ingestion_metadata(candidate)
    assert "_source_file" not in cleaned
    assert "_ingestion_note" not in cleaned
    assert cleaned["Type"] == "ACCPAY"
    assert cleaned["Contact"] == {"Name": "X"}
    # Original is not mutated.
    assert "_source_file" in candidate


def test_strip_ingestion_metadata_noop_when_clean() -> None:
    candidate = {"Type": "ACCPAY", "Date": "2026-01-01"}
    cleaned = xero_ingestion.strip_ingestion_metadata(candidate)
    assert cleaned == candidate


# ---------------------------------------------------------------------------
# org validate — catches unknown codes/types against snapshots
# ---------------------------------------------------------------------------


def _write_pack(base: Path, *, account_code: str, tax_type: str) -> Path:
    pack = base / "pack"
    pack.mkdir(parents=True, exist_ok=True)
    (pack / "company-profile.md").write_text("---\ncountry: AU\n---\n", encoding="utf-8")
    rules = {
        "schema_version": 1,
        "name": "test-rules",
        "parsers": [],
        "mappings": {
            "account": [
                {
                    "name": "supplier-x",
                    "aliases": ["Supplier X"],
                    "target": {"AccountCode": account_code, "TaxType": tax_type},
                }
            ],
            "tax": [],
            "item": [],
            "contact": [],
        },
        "dedup": {},
        "conventions": {},
    }
    xero_finance_rules.write_json_file(pack / "finance-rules.json", rules)
    return pack


def _write_snapshots(snap_dir: Path, *, account_codes: list[str], tax_types: list[str]) -> None:
    # Snapshots use the {"records": [...]} shape written by command_snapshots_fetch.
    xero_finance_rules.write_json_file(
        snap_dir / "accounts.json",
        {"schema_version": 1, "kind": "accounts", "records": [{"Code": c, "Name": f"Acct {c}"} for c in account_codes]},
    )
    xero_finance_rules.write_json_file(
        snap_dir / "tax_rates.json",
        {"schema_version": 1, "kind": "tax-rates", "records": [{"TaxType": t, "Name": t} for t in tax_types]},
    )


def test_org_validate_catches_unknown_account_and_tax() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        snap_dir = base / "snapshots"
        # Pack references account 999 / tax BOGUS — neither present in snapshots.
        pack = _write_pack(base, account_code="999", tax_type="BOGUS")
        _write_snapshots(snap_dir, account_codes=["200", "485"], tax_types=["INPUT", "OUTPUT"])

        result = run_cli(
            "org", "validate",
            "--pack-path", str(pack),
            "--snapshots", str(snap_dir),
            store=base / "tokens.json",
        )
        # Errors → exit 1.
        assert result.returncode == 1, result.stdout + result.stderr
        report = json.loads(result.stdout)
        assert report["ok"] is False
        assert report["error_count"] > 0
        rules_seen = {i["rule"] for i in report["issues"]}
        assert "unknown_account_code" in rules_seen
        assert "unknown_tax_type" in rules_seen


def test_org_validate_passes_when_codes_match() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        snap_dir = base / "snapshots"
        pack = _write_pack(base, account_code="485", tax_type="INPUT")
        _write_snapshots(snap_dir, account_codes=["200", "485"], tax_types=["INPUT", "OUTPUT"])

        result = run_cli(
            "org", "validate",
            "--pack-path", str(pack),
            "--snapshots", str(snap_dir),
            store=base / "tokens.json",
        )
        assert result.returncode == 0, result.stdout + result.stderr
        report = json.loads(result.stdout)
        assert report["ok"] is True
        assert report["error_count"] == 0


def test_org_validate_skips_comment_keys_in_tax_defaults() -> None:
    # A `_note` comment key inside ap-policy tax_defaults must not be mistaken
    # for a tax code (regression: it was flagged unknown_tax_type_in_policy).
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        snap_dir = base / "snapshots"
        pack = _write_pack(base, account_code="485", tax_type="INPUT")
        ap_policy = {
            "schema_version": 2,
            "frozen_before": None,
            "tax_defaults": {
                "_note": "backstop codes; explicit per-line tax always wins",
                "au_supplier": "INPUT",
                "default": "INPUT",
            },
        }
        (pack / "ap-policy.json").write_text(json.dumps(ap_policy), encoding="utf-8")
        _write_snapshots(snap_dir, account_codes=["200", "485"], tax_types=["INPUT", "OUTPUT"])

        result = run_cli(
            "org", "validate",
            "--pack-path", str(pack),
            "--snapshots", str(snap_dir),
            store=base / "tokens.json",
        )
        assert result.returncode == 0, result.stdout + result.stderr
        report = json.loads(result.stdout)
        assert report["ok"] is True
        assert report["error_count"] == 0
        flagged = [i for i in report["issues"] if i["rule"] == "unknown_tax_type_in_policy"]
        assert flagged == [], flagged


def test_org_validate_warns_when_snapshots_absent() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        base = Path(temp_dir)
        pack = _write_pack(base, account_code="999", tax_type="BOGUS")
        # No snapshots written → cannot validate codes; should warn, not error
        # on the missing-code front (known_* sets are empty so checks skip).
        result = run_cli(
            "org", "validate",
            "--pack-path", str(pack),
            "--snapshots", str(base / "empty-snapshots"),
            store=base / "tokens.json",
        )
        report = json.loads(result.stdout)
        assert report["snapshot_warnings"], "expected snapshot-absent warnings"


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> int:
    test_batch_preflight_accepts_valid_two_bill_batch()
    test_batch_preflight_rejects_empty()
    test_batch_preflight_rejects_non_uuid_invoice_id()
    test_batch_preflight_rejects_missing_invoice_id()
    test_batch_preflight_rejects_zero_amount()
    test_batch_preflight_rejects_negative_amount()
    test_batch_preflight_rejects_currency_rate()
    test_batch_preflight_rejects_non_accpay_type()
    test_batch_preflight_allows_explicit_accpay_type()
    test_batch_preflight_no_reference_omits_field()
    test_unmatched_alert_flags_old_accpay_payment()
    test_unmatched_alert_skips_recent_payment()
    test_unmatched_alert_skips_non_accpay()
    test_unmatched_alert_skips_payment_without_invoice()
    test_unmatched_alert_utc_no_local_skew()
    test_strip_ingestion_metadata_removes_underscore_keys()
    test_strip_ingestion_metadata_noop_when_clean()
    test_org_validate_catches_unknown_account_and_tax()
    test_org_validate_passes_when_codes_match()
    test_org_validate_warns_when_snapshots_absent()
    print("xero billing-core tests passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
