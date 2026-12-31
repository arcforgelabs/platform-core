#!/usr/bin/env python3
"""Tests for the network-free operating-model export normalizers (xero_exports)."""

from __future__ import annotations

import importlib.util
import sys
import tempfile
from decimal import Decimal
from pathlib import Path


ROOT = Path(__file__).resolve().parents[4]
MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_exports.py"

spec = importlib.util.spec_from_file_location("xero_exports", MODULE_PATH)
assert spec and spec.loader
xero_exports = importlib.util.module_from_spec(spec)
sys.modules["xero_exports"] = xero_exports
spec.loader.exec_module(xero_exports)


def _cell(value, account_id=None):
    cell = {"Value": value}
    if account_id:
        cell["Attributes"] = [{"Value": account_id, "Id": "account"}]
    return cell


# A two-segment + untracked tracking P&L: columns Lab, Parkside, Unassigned, Total.
PNL_REPORT = {
    "Rows": [
        {"RowType": "Header", "Cells": [_cell(""), _cell("Lab"), _cell("Parkside"), _cell("Unassigned"), _cell("Total")]},
        {
            "RowType": "Section",
            "Title": "Income",
            "Rows": [
                {"RowType": "Row", "Cells": [_cell("Services", "acc-200"), _cell("100.00", "acc-200"), _cell("40.00", "acc-200"), _cell("1.00", "acc-200"), _cell("141.00", "acc-200")]},
                {"RowType": "SummaryRow", "Cells": [_cell("Total Income"), _cell("100.00"), _cell("40.00"), _cell("1.00"), _cell("141.00")]},
            ],
        },
        {
            "RowType": "Section",
            "Title": "Less Cost of Sales",
            "Rows": [
                {"RowType": "Row", "Cells": [_cell("Lab Supplies", "acc-310"), _cell("30.00", "acc-310"), _cell("0.00", "acc-310"), _cell("0.00", "acc-310"), _cell("30.00", "acc-310")]},
                {"RowType": "SummaryRow", "Cells": [_cell("Total Cost of Sales"), _cell("30.00"), _cell("0.00"), _cell("0.00"), _cell("30.00")]},
            ],
        },
        {
            "RowType": "Section",
            "Title": "Less Operating Expenses",
            "Rows": [
                {"RowType": "Row", "Cells": [_cell("Rent", "acc-469"), _cell("20.00", "acc-469"), _cell("10.00", "acc-469"), _cell("5.00", "acc-469"), _cell("35.00", "acc-469")]},
                {"RowType": "SummaryRow", "Cells": [_cell("Total Operating Expenses"), _cell("20.00"), _cell("10.00"), _cell("5.00"), _cell("35.00")]},
            ],
        },
        # "Net Profit" is a plain Row in an untitled section, mirroring Xero's shape.
        {"RowType": "Section", "Title": "", "Rows": [
            {"RowType": "Row", "Cells": [_cell("Net Profit"), _cell("50.00"), _cell("30.00"), _cell("-4.00"), _cell("76.00")]},
        ]},
    ]
}

ACCOUNTS = [
    {"AccountID": "acc-200", "Code": "200", "Name": "Services Rendered", "Type": "REVENUE", "Class": "REVENUE"},
    {"AccountID": "acc-310", "Code": "310", "Name": "Lab Supplies", "Type": "DIRECTCOSTS", "Class": "EXPENSE"},
    {"AccountID": "acc-469", "Code": "469", "Name": "Rent", "Type": "EXPENSE", "Class": "EXPENSE"},
    {"AccountID": "acc-820", "Code": "820", "Name": "GST", "Type": "CURRLIAB", "Class": "LIABILITY"},
]


def test_flatten_pnl_tracking_rows_and_reconciliation() -> None:
    rows, recon = xero_exports.flatten_pnl_tracking(
        PNL_REPORT,
        ACCOUNTS,
        period_start="2026-05-01",
        period_end="2026-05-31",
        segment_map={"Parkside": "Parkside"},
        untracked_label="Shared / Unassigned",
        exported_at="2026-06-15",
    )
    # Zero cells skipped: Services(3) + LabSupplies(1) + Rent(3) = 7 rows.
    assert len(rows) == 7, [r["account_code"] for r in rows]
    # Account code + class resolved from the chart of accounts via AccountID.
    lab_supplies = [r for r in rows if r["account_code"] == "310"][0]
    assert lab_supplies["account_class"] == "DIRECTCOSTS"
    assert lab_supplies["account_name"] == "Lab Supplies"
    # Untracked column relabelled.
    untracked = [r for r in rows if r["tracking_category"] == "Shared / Unassigned"]
    assert {r["account_code"] for r in untracked} == {"200", "469"}
    # Reconciliation: net_computed == net_reported per segment (within $0.00).
    breaches = xero_exports.reconciliation_breaches(recon, Decimal("0.02"))
    assert breaches == [], breaches
    assert recon["segments"]["Lab"]["net_computed"] == "50.00"
    assert recon["segments"]["Shared / Unassigned"]["net_computed"] == "-4.00"


def test_flatten_pnl_tracking_detects_reconcile_breach() -> None:
    broken = {"Rows": [dict(r) for r in PNL_REPORT["Rows"]]}
    # Corrupt the reported Net Profit for Lab so computed != reported.
    broken["Rows"][-1] = {"RowType": "Section", "Title": "", "Rows": [
        {"RowType": "Row", "Cells": [_cell("Net Profit"), _cell("999.00"), _cell("30.00"), _cell("-4.00"), _cell("1025.00")]},
    ]}
    _, recon = xero_exports.flatten_pnl_tracking(
        broken, ACCOUNTS, period_start="2026-05-01", period_end="2026-05-31"
    )
    breaches = xero_exports.reconciliation_breaches(recon, Decimal("0.02"))
    assert any("Lab" in b for b in breaches), breaches


JOURNALS = [
    {
        "JournalNumber": 1,
        "JournalDate": "/Date(1777593600000+0000)/",  # 2026-05-01
        "SourceType": "ACCREC",
        "SourceID": "inv-1",
        "Reference": "INV-001",
        "JournalLines": [
            {"AccountID": "acc-200", "AccountCode": "200", "AccountType": "REVENUE",
             "Description": "Crown", "NetAmount": -100.0, "GrossAmount": -110.0, "TaxAmount": -10.0,
             "TrackingCategories": [{"TrackingCategoryID": "cat-h", "Name": "Division", "Option": "Lab"}]},
            {"AccountID": "acc-820", "AccountCode": "820", "AccountType": "CURRLIAB",
             "Description": "GST", "NetAmount": 10.0, "GrossAmount": 10.0, "TaxAmount": 0.0,
             "TrackingCategories": []},
        ],
    },
    {
        "JournalNumber": 2,
        "JournalDate": "/Date(1777680000000+0000)/",  # 2026-05-02
        "SourceType": "ACCPAY",
        "SourceID": "bill-1",
        "Reference": "BILL-9",
        "JournalLines": [
            {"AccountID": "acc-469", "AccountCode": "469", "AccountType": "EXPENSE",
             "Description": "Rent", "NetAmount": 20.0, "GrossAmount": 22.0, "TaxAmount": 2.0,
             "TrackingCategories": [{"TrackingCategoryID": "cat-h", "Name": "Division", "Option": "Parkside"}]},
        ],
    },
    {
        "JournalNumber": 3,
        "JournalDate": "/Date(1780272000000+0000)/",  # 2026-06-01 — outside May window
        "SourceType": "ACCPAY",
        "SourceID": "bill-2",
        "JournalLines": [
            {"AccountID": "acc-469", "AccountCode": "469", "AccountType": "EXPENSE",
             "Description": "Rent June", "NetAmount": 99.0, "GrossAmount": 99.0, "TaxAmount": 0.0,
             "TrackingCategories": []},
        ],
    },
]


def test_normalize_journals_signs_and_filters() -> None:
    rows, recon = xero_exports.normalize_journals(
        JOURNALS,
        ACCOUNTS,
        from_date="2026-05-01",
        to_date="2026-05-31",
        category_id="cat-h",
        untracked_label="Shared / Unassigned",
        exported_at="2026-06-15",
        pnl_only=True,
    )
    # GST line excluded (not a P&L account); June line excluded (out of window).
    assert len(rows) == 2, rows
    revenue = [r for r in rows if r["account_code"] == "200"][0]
    expense = [r for r in rows if r["account_code"] == "469"][0]
    # Revenue posted as a credit (-100) reads positive; cost posted as a debit (+20) reads negative.
    assert revenue["net_amount"] == "100.00"
    assert revenue["gross_amount"] == "110.00"
    assert revenue["tracking_category"] == "Lab"
    assert expense["net_amount"] == "-20.00"
    assert expense["tracking_category"] == "Parkside"
    assert revenue["transaction_date"] == "2026-05-01"
    # Per account/segment reconciliation totals.
    totals = {(t["account_code"], t["tracking_category"]): t["net_amount"] for t in recon["by_account_segment"]}
    assert totals[("200", "Lab")] == "100.00"
    assert totals[("469", "Parkside")] == "-20.00"


def test_normalize_journals_all_accounts_includes_balance_sheet() -> None:
    rows, _ = xero_exports.normalize_journals(
        JOURNALS, ACCOUNTS, from_date="2026-05-01", to_date="2026-05-31", pnl_only=False
    )
    assert any(r["account_code"] == "820" for r in rows)


def test_write_csv_roundtrip(tmp_path: Path | None = None) -> None:
    import csv

    rows, _ = xero_exports.flatten_pnl_tracking(
        PNL_REPORT, ACCOUNTS, period_start="2026-05-01", period_end="2026-05-31"
    )
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "nested" / "pnl.csv"
        xero_exports.write_csv(out, xero_exports.PNL_TRACKING_FIELDS, rows)
        with out.open(newline="") as handle:
            reader = csv.DictReader(handle)
            assert reader.fieldnames == xero_exports.PNL_TRACKING_FIELDS
            assert len(list(reader)) == len(rows)


def test_normalize_journals_pnl_only_excludes_unknown_and_empty_account_type() -> None:
    """Under pnl_only=True, lines with empty or unknown AccountType must be excluded
    and counted in reconciliation['skipped_non_pnl_lines'], not silently passed through."""
    journals_with_untyped = [
        {
            "JournalNumber": 10,
            "JournalDate": "/Date(1777593600000+0000)/",  # 2026-05-01
            "SourceType": "MANUAL",
            "SourceID": "man-1",
            "Reference": "MAN-1",
            "JournalLines": [
                # Known P&L line — should be included.
                {"AccountID": "acc-200", "AccountCode": "200", "AccountType": "REVENUE",
                 "Description": "Rev", "NetAmount": -50.0, "GrossAmount": -55.0, "TaxAmount": -5.0,
                 "TrackingCategories": []},
                # Empty AccountType — unknown, should be excluded.
                {"AccountID": "acc-999", "AccountCode": "999", "AccountType": "",
                 "Description": "Mystery", "NetAmount": 10.0, "GrossAmount": 10.0, "TaxAmount": 0.0,
                 "TrackingCategories": []},
                # Unknown AccountType (balance-sheet) — should be excluded.
                {"AccountID": "acc-820", "AccountCode": "820", "AccountType": "CURRLIAB",
                 "Description": "GST", "NetAmount": 5.0, "GrossAmount": 5.0, "TaxAmount": 0.0,
                 "TrackingCategories": []},
            ],
        }
    ]
    rows, recon = xero_exports.normalize_journals(
        journals_with_untyped,
        ACCOUNTS,
        from_date="2026-05-01",
        to_date="2026-05-31",
        pnl_only=True,
    )
    # Only the REVENUE line should be included.
    assert len(rows) == 1, rows
    assert rows[0]["account_code"] == "200"
    # Two lines were excluded (empty type + CURRLIAB).
    assert recon["skipped_non_pnl_lines"] == 2, recon


def test_flatten_pnl_tracking_matches_verbose_net_profit_label() -> None:
    """A bottom line reading 'Net Profit for the Period' (a legitimate report
    variant) must still be picked up as the reconciliation reference, so a correct
    report does not spuriously fail reconciliation on every segment."""
    report = {"Rows": [dict(r) for r in PNL_REPORT["Rows"]]}
    report["Rows"][-1] = {"RowType": "Section", "Title": "", "Rows": [
        {"RowType": "Row", "Cells": [_cell("Net Profit for the Period"), _cell("50.00"), _cell("30.00"), _cell("-4.00"), _cell("76.00")]},
    ]}
    _, recon = xero_exports.flatten_pnl_tracking(
        report, ACCOUNTS, period_start="2026-05-01", period_end="2026-05-31",
        segment_map={"Parkside": "Parkside"}, untracked_label="Shared / Unassigned",
    )
    breaches = xero_exports.reconciliation_breaches(recon, Decimal("0.02"))
    assert breaches == [], breaches
    assert recon["segments"]["Lab"]["net_reported"] == "50.00"


def test_normalize_journals_excludes_and_counts_undated_lines_in_window() -> None:
    """In a windowed export, a journal whose date cannot be parsed must be excluded
    (not included with a blank date) and its lines counted in skipped_undated_lines."""
    undated = [
        {
            "JournalNumber": 50,
            "JournalDate": "not-a-date",  # unparseable → _journal_date returns None
            "SourceType": "MANUAL",
            "JournalLines": [
                {"AccountID": "acc-200", "AccountCode": "200", "AccountType": "REVENUE",
                 "NetAmount": -10.0, "GrossAmount": -11.0, "TaxAmount": -1.0, "TrackingCategories": []},
                {"AccountID": "acc-469", "AccountCode": "469", "AccountType": "EXPENSE",
                 "NetAmount": 5.0, "GrossAmount": 5.0, "TaxAmount": 0.0, "TrackingCategories": []},
            ],
        }
    ]
    rows, recon = xero_exports.normalize_journals(
        undated, ACCOUNTS, from_date="2026-05-01", to_date="2026-05-31", pnl_only=True
    )
    assert rows == [], rows
    assert recon["skipped_undated_lines"] == 2, recon

    # Without a window, undated lines are kept (there is no window to fall outside of).
    rows_unwindowed, recon_unwindowed = xero_exports.normalize_journals(
        undated, ACCOUNTS, from_date="", to_date="", pnl_only=True
    )
    assert len(rows_unwindowed) == 2, rows_unwindowed
    assert recon_unwindowed["skipped_undated_lines"] == 0, recon_unwindowed


def test_normalize_journals_account_ids_restriction_excludes_blank_account_id() -> None:
    """With an account_ids restriction active, a line whose AccountID is blank must be
    excluded, not slip through, so a restricted export contains only requested accounts."""
    journals = [
        {
            "JournalNumber": 70,
            "JournalDate": "/Date(1777593600000+0000)/",  # 2026-05-01
            "SourceType": "MANUAL",
            "JournalLines": [
                {"AccountID": "acc-200", "AccountCode": "200", "AccountType": "REVENUE",
                 "NetAmount": -10.0, "GrossAmount": -10.0, "TaxAmount": 0.0, "TrackingCategories": []},
                # Blank AccountID — must be excluded when a restriction is active.
                {"AccountID": "", "AccountCode": "200", "AccountType": "REVENUE",
                 "NetAmount": -5.0, "GrossAmount": -5.0, "TaxAmount": 0.0, "TrackingCategories": []},
            ],
        }
    ]
    rows, _ = xero_exports.normalize_journals(
        journals, ACCOUNTS, from_date="2026-05-01", to_date="2026-05-31",
        account_ids={"acc-200"}, pnl_only=True,
    )
    assert len(rows) == 1, rows
    assert rows[0]["net_amount"] == "10.00"


def test_journal_date_applies_timezone_offset() -> None:
    """_journal_date must apply the ±HHMM offset from the MS-JSON timestamp so the
    local accounting date is preserved rather than the UTC date."""
    # /Date(0+1000)/ — epoch midnight UTC, but UTC+10:00 makes it 10:00 AM on 1970-01-01
    # which is still 1970-01-01. Use an offset that crosses midnight.
    # 1777507200000 ms = 2026-04-30T00:00:00Z. With +1100 that's 2026-04-30T11:00:00+11
    # — still 2026-04-30.
    # Use a case that crosses midnight: 1777507200000 = 2026-04-30T00:00:00Z.
    # Subtracting 2 hours (offset -0200) gives 2026-04-29T22:00:00Z → should be 2026-04-29.
    journal_minus2 = {"JournalDate": "/Date(1777507200000-0200)/"}
    date_minus2 = xero_exports._journal_date(journal_minus2)
    assert date_minus2 == "2026-04-29", f"expected 2026-04-29 (UTC-2 crosses midnight back), got {date_minus2}"

    # Adding +1400 (UTC+14, maximum legal offset) should advance the date.
    # 1777507200000 = 2026-04-30T00:00:00Z; +14:00 → 2026-04-30T14:00:00+14 = 2026-04-30.
    # Use offset +1100 to advance: 2026-04-30T00:00:00Z + 11h = 2026-04-30T11:00:00 — still same day.
    # Instead confirm a +0000 offset gives UTC date unchanged.
    journal_utc = {"JournalDate": "/Date(1777507200000+0000)/"}
    date_utc = xero_exports._journal_date(journal_utc)
    assert date_utc == "2026-04-30", f"expected 2026-04-30 (UTC+0), got {date_utc}"

    # No offset at all — treated as UTC (same as +0000).
    journal_no_offset = {"JournalDate": "/Date(1777507200000)/"}
    date_no_offset = xero_exports._journal_date(journal_no_offset)
    assert date_no_offset == "2026-04-30", f"expected 2026-04-30 (no offset → UTC), got {date_no_offset}"


if __name__ == "__main__":
    test_flatten_pnl_tracking_rows_and_reconciliation()
    test_flatten_pnl_tracking_detects_reconcile_breach()
    test_normalize_journals_signs_and_filters()
    test_normalize_journals_all_accounts_includes_balance_sheet()
    test_normalize_journals_pnl_only_excludes_unknown_and_empty_account_type()
    test_flatten_pnl_tracking_matches_verbose_net_profit_label()
    test_normalize_journals_excludes_and_counts_undated_lines_in_window()
    test_normalize_journals_account_ids_restriction_excludes_blank_account_id()
    test_journal_date_applies_timezone_offset()
    test_write_csv_roundtrip()
    print("xero exports tests passed.")
