#!/usr/bin/env python3
"""Tests for the Phase 3 sidecar ingestion helper.

Self-contained __main__ runner like the sibling test files. No network.
"""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_ingestion.py"
sys.path.insert(0, str(MODULE_PATH.parent))

spec = importlib.util.spec_from_file_location("xero_ingestion", MODULE_PATH)
ing = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(ing)


# ---------------------------------------------------------------------------
# parse_text_sidecar
# ---------------------------------------------------------------------------


def test_parse_text_sidecar_basic() -> None:
    text = (
        "supplier: Example Pty Ltd\n"
        "date: 2026-06-10\n"
        "total: 220.00\n"
        "reference: INV-001\n"
    )
    raw = ing.parse_text_sidecar(text)
    assert raw["supplier"] == "Example Pty Ltd"
    assert raw["date"] == "2026-06-10"
    assert raw["total"] == "220.00"
    assert raw["reference"] == "INV-001"


def test_parse_text_sidecar_comments_and_blank_lines() -> None:
    text = (
        "# This is a comment\n"
        "\n"
        "supplier: Acme Corp\n"
        "date: 2026-01-15\n"
        "total: 99.00\n"
    )
    raw = ing.parse_text_sidecar(text)
    assert raw["supplier"] == "Acme Corp"
    assert "total" in raw


def test_parse_text_sidecar_rejects_malformed_line() -> None:
    try:
        ing.parse_text_sidecar("no-colon-here\n")
    except ing.IngestionError:
        return
    raise AssertionError("expected IngestionError for line without colon")


def test_parse_text_sidecar_ignores_unknown_keys() -> None:
    text = "supplier: Foo\ndate: 2026-01-01\ntotal: 1.0\nunknown_key: ignored\n"
    raw = ing.parse_text_sidecar(text)
    assert "unknown_key" not in raw


def test_parse_text_sidecar_invoice_number_aliases() -> None:
    text = "supplier: Foo\ndate: 2026-01-01\ntotal: 1.0\ninvoicenumber: INV-99\n"
    raw = ing.parse_text_sidecar(text)
    assert raw.get("invoice_number") == "INV-99"


# ---------------------------------------------------------------------------
# normalise_candidate
# ---------------------------------------------------------------------------


def test_normalise_candidate_minimal() -> None:
    raw = {"supplier": "ACME", "date": "2026-06-10", "total": 100.0}
    c = ing.normalise_candidate(raw)
    assert c["Type"] == "ACCPAY"
    assert c["Status"] == "DRAFT"
    assert c["Date"] == "2026-06-10"
    assert c["Contact"]["Name"] == "ACME"
    assert len(c["LineItems"]) == 1
    assert c["LineItems"][0]["LineAmount"] == 100.0
    assert c["CurrencyCode"] == "AUD"


def test_normalise_candidate_with_lines() -> None:
    raw = {
        "supplier": "Cloud Co",
        "date": "2026-05-01",
        "total": 220.0,
        "reference": "INV-2026-01",
        "lines": [
            {"account": "485", "tax": "INPUT", "amount": 200.0, "description": "Subscription"},
            {"account": "485", "tax": "INPUT", "amount": 20.0},
        ],
    }
    c = ing.normalise_candidate(raw)
    assert c["Reference"] == "INV-2026-01"
    assert len(c["LineItems"]) == 2
    assert c["LineItems"][0]["TaxType"] == "INPUT"
    assert c["LineItems"][1]["AccountCode"] == "485"
    assert c["LineItems"][1]["LineAmount"] == 20.0


def test_normalise_candidate_missing_supplier() -> None:
    try:
        ing.normalise_candidate({"date": "2026-01-01", "total": 50.0})
    except ing.IngestionError as exc:
        assert "supplier" in str(exc)
        return
    raise AssertionError("expected IngestionError for missing supplier")


def test_normalise_candidate_missing_date() -> None:
    try:
        ing.normalise_candidate({"supplier": "Foo", "total": 50.0})
    except ing.IngestionError as exc:
        assert "date" in str(exc)
        return
    raise AssertionError("expected IngestionError for missing date")


def test_normalise_candidate_bad_date_format() -> None:
    try:
        ing.normalise_candidate({"supplier": "Foo", "date": "10/06/2026", "total": 50.0})
    except ing.IngestionError as exc:
        assert "YYYY-MM-DD" in str(exc)
        return
    raise AssertionError("expected IngestionError for bad date format")


def test_normalise_candidate_missing_total() -> None:
    try:
        ing.normalise_candidate({"supplier": "Foo", "date": "2026-01-01"})
    except ing.IngestionError as exc:
        assert "total" in str(exc)
        return
    raise AssertionError("expected IngestionError for missing total")


def test_normalise_candidate_bad_currency() -> None:
    try:
        ing.normalise_candidate({"supplier": "Foo", "date": "2026-01-01", "total": 10, "currency": "AUDD"})
    except ing.IngestionError as exc:
        assert "currency" in str(exc).lower() or "ISO" in str(exc)
        return
    raise AssertionError("expected IngestionError for bad currency")


def test_normalise_candidate_source_file_embedded() -> None:
    raw = {"supplier": "X", "date": "2026-01-01", "total": 1.0}
    c = ing.normalise_candidate(raw, source_file="/tmp/invoice.pdf")
    assert c["_source_file"] == "/tmp/invoice.pdf"


def test_normalise_candidate_note_embedded() -> None:
    raw = {"supplier": "X", "date": "2026-01-01", "total": 1.0, "note": "renewal"}
    c = ing.normalise_candidate(raw)
    assert c.get("_ingestion_note") == "renewal"


def test_normalise_candidate_line_missing_amount() -> None:
    raw = {
        "supplier": "X", "date": "2026-01-01", "total": 50.0,
        "lines": [{"account": "485", "tax": "INPUT", "amount": None}],
    }
    try:
        ing.normalise_candidate(raw)
    except ing.IngestionError as exc:
        assert "amount" in str(exc)
        return
    raise AssertionError("expected IngestionError for missing line amount")


# ---------------------------------------------------------------------------
# load_sidecar (round-trip via temp files)
# ---------------------------------------------------------------------------


def test_load_sidecar_json() -> None:
    payload = {"supplier": "JSON Corp", "date": "2026-06-10", "total": 55.0}
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(payload, f)
        path = f.name
    raw = ing.load_sidecar(path)
    assert raw["supplier"] == "JSON Corp"


def test_load_sidecar_text() -> None:
    content = "supplier: Text Corp\ndate: 2026-06-10\ntotal: 77.00\n"
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
        f.write(content)
        path = f.name
    raw = ing.load_sidecar(path)
    assert raw["supplier"] == "Text Corp"
    assert raw["total"] == "77.00"


def test_load_sidecar_missing_file() -> None:
    try:
        ing.load_sidecar("/tmp/xero-test-nonexistent-sidecar-xyz.json")
    except ing.IngestionError as exc:
        assert "not found" in str(exc)
        return
    raise AssertionError("expected IngestionError for missing file")


def test_load_sidecar_invalid_json() -> None:
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        f.write("{not valid json")
        path = f.name
    try:
        ing.load_sidecar(path)
    except ing.IngestionError as exc:
        assert "JSON" in str(exc)
        return
    raise AssertionError("expected IngestionError for invalid JSON")


# ---------------------------------------------------------------------------
# ingest_sidecar (integration)
# ---------------------------------------------------------------------------


def test_ingest_sidecar_end_to_end() -> None:
    payload = {
        "supplier": "E2E Supplier",
        "date": "2026-06-10",
        "total": 330.0,
        "reference": "E2E-001",
        "lines": [{"account": "485", "tax": "INPUT", "amount": 300.0, "description": "Services"}],
    }
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(payload, f)
        path = f.name
    c = ing.ingest_sidecar(path, source_file="/tmp/e2e-invoice.pdf")
    assert c["Type"] == "ACCPAY"
    assert c["Contact"]["Name"] == "E2E Supplier"
    assert c["Reference"] == "E2E-001"
    assert c["_source_file"] == "/tmp/e2e-invoice.pdf"


# ---------------------------------------------------------------------------
# candidate_to_draft_bill_args
# ---------------------------------------------------------------------------


def test_candidate_to_draft_bill_args() -> None:
    candidate = {
        "Type": "ACCPAY",
        "Contact": {"Name": "ACME"},
        "Date": "2026-06-10",
        "Reference": "INV-001",
        "LineItems": [
            {"AccountCode": "485", "TaxType": "INPUT", "LineAmount": 100.0, "Description": "Software"},
        ],
        "LineAmountTypes": "Exclusive",
    }
    args = ing.candidate_to_draft_bill_args(candidate)
    assert "--contact-id" in args
    assert "ACME" in args
    assert "--bill-date" in args
    assert "2026-06-10" in args
    assert "--reference" in args
    assert "INV-001" in args
    assert "--line" in args
    # Find the line spec
    line_idx = args.index("--line") + 1
    spec = args[line_idx]
    assert "485" in spec
    assert "INPUT" in spec
    assert "100.0" in spec


def test_candidate_to_draft_bill_args_no_lat_override_if_exclusive() -> None:
    candidate = {
        "Contact": {"Name": "X"},
        "Date": "2026-01-01",
        "LineItems": [{"AccountCode": "100", "TaxType": "INPUT", "LineAmount": 10.0}],
        "LineAmountTypes": "Exclusive",
    }
    args = ing.candidate_to_draft_bill_args(candidate)
    assert "--line-amount-types" not in args  # Exclusive is the default, no flag needed


def test_candidate_to_draft_bill_args_inclusive_lat() -> None:
    candidate = {
        "Contact": {"Name": "X"},
        "Date": "2026-01-01",
        "LineItems": [{"AccountCode": "100", "TaxType": "INPUT", "LineAmount": 10.0}],
        "LineAmountTypes": "Inclusive",
    }
    args = ing.candidate_to_draft_bill_args(candidate)
    assert "--line-amount-types" in args
    idx = args.index("--line-amount-types")
    assert args[idx + 1] == "Inclusive"


# ---------------------------------------------------------------------------
# parse_money
# ---------------------------------------------------------------------------


def test_parse_money() -> None:
    assert ing.parse_money(100) == 100.0
    assert ing.parse_money("220.50") == 220.50
    assert ing.parse_money("$1,200.00") == 1200.0
    assert ing.parse_money(None) is None
    assert ing.parse_money("") is None
    assert ing.parse_money("abc") is None


# ---------------------------------------------------------------------------
# ui_ingestion_lanes_note
# ---------------------------------------------------------------------------


def test_ui_ingestion_lanes_note_mentions_hubdoc_and_bills_email() -> None:
    note = ing.ui_ingestion_lanes_note()
    assert "Hubdoc" in note
    assert "email" in note.lower() or "bills" in note.lower()
    assert "API" in note


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> int:
    test_parse_text_sidecar_basic()
    test_parse_text_sidecar_comments_and_blank_lines()
    test_parse_text_sidecar_rejects_malformed_line()
    test_parse_text_sidecar_ignores_unknown_keys()
    test_parse_text_sidecar_invoice_number_aliases()
    test_normalise_candidate_minimal()
    test_normalise_candidate_with_lines()
    test_normalise_candidate_missing_supplier()
    test_normalise_candidate_missing_date()
    test_normalise_candidate_bad_date_format()
    test_normalise_candidate_missing_total()
    test_normalise_candidate_bad_currency()
    test_normalise_candidate_source_file_embedded()
    test_normalise_candidate_note_embedded()
    test_normalise_candidate_line_missing_amount()
    test_load_sidecar_json()
    test_load_sidecar_text()
    test_load_sidecar_missing_file()
    test_load_sidecar_invalid_json()
    test_ingest_sidecar_end_to_end()
    test_candidate_to_draft_bill_args()
    test_candidate_to_draft_bill_args_no_lat_override_if_exclusive()
    test_candidate_to_draft_bill_args_inclusive_lat()
    test_parse_money()
    test_ui_ingestion_lanes_note_mentions_hubdoc_and_bills_email()
    print("xero ingestion tests passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
