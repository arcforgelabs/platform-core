#!/usr/bin/env python3
"""Tests for the Phase 5 payroll/super pure helpers.

Self-contained __main__ runner like the sibling test files. No network.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_payroll.py"
sys.path.insert(0, str(MODULE_PATH.parent))

spec = importlib.util.spec_from_file_location("xero_payroll", MODULE_PATH)
pay = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(pay)


# ---------------------------------------------------------------------------
# sg_due_cadence
# ---------------------------------------------------------------------------


def test_sg_due_cadence_quarterly_before_cutover() -> None:
    assert pay.sg_due_cadence("2026-06-30") == "quarterly"
    assert pay.sg_due_cadence("2025-12-31") == "quarterly"
    assert pay.sg_due_cadence("2026-06-29") == "quarterly"


def test_sg_due_cadence_per_payday_from_cutover() -> None:
    assert pay.sg_due_cadence("2026-07-01") == "per-payday"
    assert pay.sg_due_cadence("2027-01-15") == "per-payday"


def test_sg_due_cadence_accepts_date_object() -> None:
    import datetime
    assert pay.sg_due_cadence(datetime.date(2026, 6, 30)) == "quarterly"
    assert pay.sg_due_cadence(datetime.date(2026, 7, 1)) == "per-payday"


def test_sg_due_cadence_rejects_bad_date() -> None:
    try:
        pay.sg_due_cadence("not-a-date")
    except pay.PayrollError:
        return
    raise AssertionError("expected PayrollError for bad date")


# ---------------------------------------------------------------------------
# quarterly_sg_due_date
# ---------------------------------------------------------------------------


def test_quarterly_sg_due_date_all_quarters() -> None:
    # Q3 Jan–Mar: due 28 Apr
    assert pay.quarterly_sg_due_date("2026-01-15") == "2026-04-28"
    assert pay.quarterly_sg_due_date("2026-03-31") == "2026-04-28"
    # Q4 Apr–Jun: due 28 Jul
    assert pay.quarterly_sg_due_date("2026-04-01") == "2026-07-28"
    assert pay.quarterly_sg_due_date("2026-06-30") == "2026-07-28"
    # Q1 Jul–Sep: due 28 Oct
    assert pay.quarterly_sg_due_date("2025-07-01") == "2025-10-28"
    assert pay.quarterly_sg_due_date("2025-09-30") == "2025-10-28"
    # Q2 Oct–Dec: due 28 Jan next year
    assert pay.quarterly_sg_due_date("2025-10-01") == "2026-01-28"
    assert pay.quarterly_sg_due_date("2025-12-31") == "2026-01-28"


def test_quarterly_sg_due_date_returns_none_for_per_payday() -> None:
    result = pay.quarterly_sg_due_date("2026-07-01")
    assert result is None


# ---------------------------------------------------------------------------
# sg_due_date
# ---------------------------------------------------------------------------


def test_sg_due_date_quarterly() -> None:
    assert pay.sg_due_date("2026-06-15") == "2026-07-28"


def test_sg_due_date_per_payday() -> None:
    # For per-payday, the due date is the pay date itself.
    assert pay.sg_due_date("2026-07-15") == "2026-07-15"
    assert pay.sg_due_date("2027-03-10") == "2027-03-10"


# ---------------------------------------------------------------------------
# compute_sg_accrual
# ---------------------------------------------------------------------------


def test_compute_sg_accrual_basic() -> None:
    result = pay.compute_sg_accrual(1000.0, sg_rate=0.12)
    assert result["sg_amount"] == 120.0
    assert result["sg_rate"] == 0.12
    assert result["sg_rate_pct"] == 12.0
    assert result["ordinary_earnings"] == 1000.0
    assert result["advisory_only"] is True
    assert result["rate_verification_required"] is True
    assert "rate_verify_url" in result


def test_compute_sg_accrual_rounding() -> None:
    # 1500.75 * 0.12 = 180.09
    result = pay.compute_sg_accrual(1500.75, sg_rate=0.12)
    assert result["sg_amount"] == 180.09


def test_compute_sg_accrual_no_verify_flag() -> None:
    result = pay.compute_sg_accrual(1000.0, sg_rate=0.12, verify_rate=False)
    assert "rate_verification_required" not in result
    assert "rate_verify_url" not in result


def test_compute_sg_accrual_rejects_bad_rate() -> None:
    for bad_rate in (0, -0.05, 1.5, "0.12"):
        try:
            pay.compute_sg_accrual(1000.0, sg_rate=bad_rate)
        except pay.PayrollError:
            continue
        raise AssertionError(f"expected PayrollError for sg_rate={bad_rate!r}")


def test_compute_sg_accrual_rejects_bad_earnings() -> None:
    try:
        pay.compute_sg_accrual("not-a-number", sg_rate=0.12)
    except pay.PayrollError:
        return
    raise AssertionError("expected PayrollError for bad ordinary_earnings")


def test_compute_sg_accrual_default_rate_is_defined() -> None:
    # SG_RATE_DEFAULT must be a positive fraction ≤ 1.
    assert 0 < pay.SG_RATE_DEFAULT <= 1


# ---------------------------------------------------------------------------
# check_payroll_scopes
# ---------------------------------------------------------------------------


def test_check_payroll_scopes_all_granted() -> None:
    granted = " ".join(sorted(pay.REQUIRED_PAYROLL_SCOPES)) + " accounting.invoices"
    result = pay.check_payroll_scopes(granted)
    assert result["scopes_ok"] is True
    assert result["missing"] == []
    assert result["consent_instructions"] is None


def test_check_payroll_scopes_none_granted() -> None:
    result = pay.check_payroll_scopes("openid profile email offline_access")
    assert result["scopes_ok"] is False
    assert set(result["missing"]) == pay.REQUIRED_PAYROLL_SCOPES
    assert result["consent_instructions"] is not None
    assert "re-run" in result["consent_instructions"].lower() or "auth login" in result["consent_instructions"]


def test_check_payroll_scopes_partial() -> None:
    granted = "payroll.employees payroll.timesheets"
    result = pay.check_payroll_scopes(granted)
    assert result["scopes_ok"] is False
    assert "payroll.payruns" in result["missing"]


def test_check_payroll_scopes_accepts_list() -> None:
    granted_list = list(pay.REQUIRED_PAYROLL_SCOPES)
    result = pay.check_payroll_scopes(granted_list)
    assert result["scopes_ok"] is True


# ---------------------------------------------------------------------------
# payrun_preflight_summary
# ---------------------------------------------------------------------------


def test_payrun_preflight_summary_quarterly() -> None:
    employees = [
        {"employee_id": "emp-1", "name": "Alice", "ordinary_earnings": 2000.0},
        {"employee_id": "emp-2", "name": "Bob", "ordinary_earnings": 1500.0},
    ]
    summary = pay.payrun_preflight_summary(
        pay_date="2026-06-15",
        employees=employees,
        sg_rate=0.12,
    )
    assert summary["ok"] is True
    assert summary["mode"] == "dry-run"
    assert summary["sg_cadence"] == "quarterly"
    assert summary["sg_due_date"] == "2026-07-28"
    assert summary["employee_count"] == 2
    assert summary["total_gross_ordinary_earnings"] == 3500.0
    assert summary["total_sg_accrual"] == round(3500.0 * 0.12, 2)
    assert summary["rate_verification_required"] is True
    assert "honesty_notice" in summary
    assert "STP" in summary["honesty_notice"]
    assert "super" in summary["honesty_notice"].lower()


def test_payrun_preflight_summary_per_payday() -> None:
    employees = [{"employee_id": "emp-1", "name": "Alice", "ordinary_earnings": 3000.0}]
    summary = pay.payrun_preflight_summary(
        pay_date="2026-07-15",
        employees=employees,
        sg_rate=0.12,
    )
    assert summary["sg_cadence"] == "per-payday"
    assert summary["sg_due_date"] == "2026-07-15"


def test_cli_payrun_keeps_rows_out_of_stdout() -> None:
    import argparse
    import json
    import tempfile
    from unittest.mock import patch
    import xero_core as core

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "rows.json"
        path.write_text(json.dumps([{"employee_id": "row-id", "name": "Sample", "ordinary_earnings": 100}]))
        report = path.with_name("report.json")
        for out in (None, str(report)):
            args = argparse.Namespace(employees=str(path), pay_date="2026-07-15", sg_rate=0.12, out=out)
            with patch.object(core, "_check_payroll_scope_gate", return_value=None), patch.object(core, "write_json") as emit:
                assert core.command_payroll_prepare_payrun(args) == 0
                payload = emit.call_args.args[0]
                assert payload["employee_count"] == 1
                assert "employees" not in payload and "row-id" not in json.dumps(payload)
        assert json.loads(report.read_text())["employees"][0]["employee_id"] == "row-id"
        assert report.stat().st_mode & 0o077 == 0


def test_payrun_preflight_summary_rejects_missing_earnings() -> None:
    employees = [{"employee_id": "emp-1", "name": "Alice"}]
    try:
        pay.payrun_preflight_summary(pay_date="2026-06-15", employees=employees, sg_rate=0.12)
    except pay.PayrollError as exc:
        assert "ordinary_earnings" in str(exc)
        return
    raise AssertionError("expected PayrollError for missing ordinary_earnings")


def test_payrun_preflight_summary_embeds_super_fund_usi() -> None:
    employees = [
        {
            "employee_id": "emp-1",
            "name": "Alice",
            "ordinary_earnings": 2000.0,
            "super_fund_usi": "SUN0100AU",
        }
    ]
    summary = pay.payrun_preflight_summary(
        pay_date="2026-06-15", employees=employees, sg_rate=0.12
    )
    assert summary["employees"][0]["super_fund_usi"] == "SUN0100AU"


def test_payrun_preflight_summary_honesty_notice_denies_api_super() -> None:
    employees = [{"employee_id": "e", "name": "E", "ordinary_earnings": 1000.0}]
    summary = pay.payrun_preflight_summary(pay_date="2026-06-01", employees=employees, sg_rate=0.12)
    notice = summary["honesty_notice"]
    assert "cannot" in notice.lower() or "not" in notice.lower()
    assert "super" in notice.lower()


# ---------------------------------------------------------------------------
# Constants and documentation
# ---------------------------------------------------------------------------


def test_payday_super_cutover_is_2026_07_01() -> None:
    import datetime
    assert pay.PAYDAY_SUPER_CUTOVER == datetime.date(2026, 7, 1)


def test_sg_rate_verify_url_is_ato() -> None:
    assert "ato.gov.au" in pay.SG_RATE_VERIFY_URL


def test_required_payroll_scopes_nonempty() -> None:
    assert len(pay.REQUIRED_PAYROLL_SCOPES) >= 4
    assert "payroll.employees" in pay.REQUIRED_PAYROLL_SCOPES
    assert "payroll.payruns" in pay.REQUIRED_PAYROLL_SCOPES


# ---------------------------------------------------------------------------
# check_payroll_read_scopes
# ---------------------------------------------------------------------------


def test_check_payroll_read_scopes_read_scopes_accepted() -> None:
    granted = "payroll.employees.read payroll.payruns.read"
    result = pay.check_payroll_read_scopes(granted)
    assert result["scopes_ok"] is True
    assert result["missing"] == []
    assert result["consent_instructions"] is None


def test_check_payroll_read_scopes_write_scopes_satisfy_read() -> None:
    # Write scopes must be accepted in place of read scopes.
    granted = "payroll.employees payroll.payruns"
    result = pay.check_payroll_read_scopes(granted)
    assert result["scopes_ok"] is True
    assert result["missing"] == []


def test_check_payroll_read_scopes_mixed_write_and_read() -> None:
    # One write scope, one read scope — both combinations accepted.
    granted = "payroll.employees payroll.payruns.read"
    result = pay.check_payroll_read_scopes(granted)
    assert result["scopes_ok"] is True

    granted2 = "payroll.employees.read payroll.payruns"
    result2 = pay.check_payroll_read_scopes(granted2)
    assert result2["scopes_ok"] is True


def test_check_payroll_read_scopes_no_payroll_scopes() -> None:
    granted = "openid profile email offline_access accounting.invoices"
    result = pay.check_payroll_read_scopes(granted)
    assert result["scopes_ok"] is False
    assert set(result["missing"]) == pay.REQUIRED_PAYROLL_READ_SCOPES
    assert result["consent_instructions"] is not None


def test_check_payroll_read_scopes_partial() -> None:
    granted = "payroll.employees.read"
    result = pay.check_payroll_read_scopes(granted)
    assert result["scopes_ok"] is False
    assert "payroll.payruns.read" in result["missing"]


def test_check_payroll_read_scopes_accepts_list() -> None:
    granted_list = ["payroll.employees.read", "payroll.payruns.read"]
    result = pay.check_payroll_read_scopes(granted_list)
    assert result["scopes_ok"] is True


def test_required_payroll_read_scopes_defined() -> None:
    assert "payroll.employees.read" in pay.REQUIRED_PAYROLL_READ_SCOPES
    assert "payroll.payruns.read" in pay.REQUIRED_PAYROLL_READ_SCOPES


def test_check_payroll_read_scopes_per_command_granularity() -> None:
    """Per-command `required` set: avoids over-blocking (pay-runs needs only
    payruns.read) and under-blocking (get-payslip needs payslip.read, which a
    payruns-only token lacks). Write variants satisfy their read requirement."""
    only_payruns = "payroll.payruns.read"
    # list-pay-runs / list-payslips need only payruns.read
    assert pay.check_payroll_read_scopes(only_payruns, required={"payroll.payruns.read"})["scopes_ok"] is True
    # get-payslip needs payslip.read — a payruns-only token must be refused
    assert pay.check_payroll_read_scopes(only_payruns, required={"payroll.payslip.read"})["scopes_ok"] is False
    # write variant satisfies the read requirement
    assert pay.check_payroll_read_scopes("payroll.payslip", required={"payroll.payslip.read"})["scopes_ok"] is True
    # employee-pay-template needs employees.read
    assert pay.check_payroll_read_scopes("payroll.employees.read", required={"payroll.employees.read"})["scopes_ok"] is True
    assert pay.check_payroll_read_scopes(only_payruns, required={"payroll.employees.read"})["scopes_ok"] is False


def test_payslip_gross_fixed_amount_zero_falls_through_to_rate_units() -> None:
    """A line with FixedAmount=0 alongside rate/units must use rate*units, not 0
    (silent gross undercount regression guard)."""
    payslip = {"EarningsLines": [{"FixedAmount": 0, "RatePerUnit": 10.0, "NumberOfUnits": 3}]}
    assert pay._payslip_gross(payslip) == 30.0
    # A real FixedAmount still wins (and short-circuits rate*units).
    payslip2 = {"EarningsLines": [{"FixedAmount": 500.0, "RatePerUnit": 10.0, "NumberOfUnits": 3}]}
    assert pay._payslip_gross(payslip2) == 500.0


# ---------------------------------------------------------------------------
# read_pay_runs (mocked HTTP)
# ---------------------------------------------------------------------------


def _make_fake_http_get(responses: dict[str, Any], captured: list[str] | None = None) -> Any:
    """Return a fake http_get_json that serves canned responses by URL prefix.

    If ``captured`` is provided, every requested URL is appended to it so the
    caller can assert on the exact URL (path + query) that was built.
    """
    def _fake(url: str, headers: dict[str, str]) -> Any:
        if captured is not None:
            captured.append(url)
        for prefix, data in responses.items():
            if url.startswith(prefix):
                return data
        raise AssertionError(f"Unexpected URL in test: {url!r}")
    return _fake


def test_read_pay_runs_basic(monkeypatch: Any = None) -> None:
    """read_pay_runs parses PayRuns and sums Wages into gross_total."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {
        "PayRuns": [
            {"PayRunID": "pr-1", "PaymentDate": "2026-05-31", "Wages": 3000.0},
            {"PayRunID": "pr-2", "PaymentDate": "2026-04-30", "Wages": 2800.50},
        ]
    }
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get({"https://api.xero.com/payroll.xro/1.0/PayRuns": canned})
    try:
        result = pay.read_pay_runs({"access_token": "tok"}, "tenant-abc")
        assert len(result["PayRuns"]) == 2
        assert result["gross_total"] == round(3000.0 + 2800.50, 2)
    finally:
        xero_core.http_get_json = original


def test_read_pay_runs_empty(monkeypatch: Any = None) -> None:
    """read_pay_runs handles an empty PayRuns list."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get({"https://api.xero.com/payroll.xro/1.0/PayRuns": {"PayRuns": []}})
    try:
        result = pay.read_pay_runs({"access_token": "tok"}, "tenant-abc")
        assert result["PayRuns"] == []
        assert result["gross_total"] == 0.0
    finally:
        xero_core.http_get_json = original


def test_read_pay_runs_no_fromdate_todate_params() -> None:
    """read_pay_runs no longer takes/sends fromDate/toDate (unsupported by GET /PayRuns)."""
    import importlib
    import inspect
    xero_core = importlib.import_module("xero_core")

    # The function signature must NOT expose from_date/to_date anymore.
    params = set(inspect.signature(pay.read_pay_runs).parameters)
    assert "from_date" not in params
    assert "to_date" not in params
    assert {"where", "page", "order"} <= params

    captured: list[str] = []
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get(
        {"https://api.xero.com/payroll.xro/1.0/PayRuns": {"PayRuns": []}}, captured
    )
    try:
        # No filters → bare /PayRuns with NO query string at all.
        pay.read_pay_runs({"access_token": "tok"}, "tenant-abc")
        assert captured[-1] == "https://api.xero.com/payroll.xro/1.0/PayRuns"
        assert "fromDate" not in captured[-1] and "toDate" not in captured[-1]
        # A where clause is passed through as ?where=...
        captured.clear()
        pay.read_pay_runs({"access_token": "tok"}, "tenant-abc", where="Status==\"POSTED\"", page=2)
        assert "where=" in captured[-1]
        assert "page=2" in captured[-1]
        assert "fromDate" not in captured[-1] and "toDate" not in captured[-1]
    finally:
        xero_core.http_get_json = original


# ---------------------------------------------------------------------------
# read_timesheets (mocked HTTP) — filterable, unlike upstream list-timesheets
# ---------------------------------------------------------------------------


def test_read_timesheets_basic() -> None:
    """read_timesheets parses Timesheets and sums Hours into hours_total."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {
        "Timesheets": [
            {"TimesheetID": "ts-1", "EmployeeID": "e-1", "Hours": 24.0, "Status": "APPROVED"},
            {"TimesheetID": "ts-2", "EmployeeID": "e-2", "Hours": 10.5, "Status": "APPROVED"},
        ]
    }
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get({"https://api.xero.com/payroll.xro/1.0/Timesheets": canned})
    try:
        result = pay.read_timesheets({"access_token": "tok"}, "tenant-abc")
        assert len(result["Timesheets"]) == 2
        assert result["hours_total"] == round(24.0 + 10.5, 2)
    finally:
        xero_core.http_get_json = original


def test_read_timesheets_empty() -> None:
    """read_timesheets handles an empty Timesheets list."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get({"https://api.xero.com/payroll.xro/1.0/Timesheets": {"Timesheets": []}})
    try:
        result = pay.read_timesheets({"access_token": "tok"}, "tenant-abc")
        assert result["Timesheets"] == []
        assert result["hours_total"] == 0.0
    finally:
        xero_core.http_get_json = original


def test_read_timesheets_where_page_order_passthrough() -> None:
    """read_timesheets forwards where/page/order as query params; bare call sends none."""
    import importlib
    import inspect
    xero_core = importlib.import_module("xero_core")

    params = set(inspect.signature(pay.read_timesheets).parameters)
    assert {"where", "page", "order"} <= params

    captured: list[str] = []
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get(
        {"https://api.xero.com/payroll.xro/1.0/Timesheets": {"Timesheets": []}}, captured
    )
    try:
        # No params → bare /Timesheets, no query string.
        pay.read_timesheets({"access_token": "tok"}, "tenant-abc")
        assert captured[-1] == "https://api.xero.com/payroll.xro/1.0/Timesheets"
        # where/page/order are forwarded.
        captured.clear()
        pay.read_timesheets(
            {"access_token": "tok"}, "tenant-abc",
            where='StartDate >= DateTime(2026, 6, 1)', page=2, order="StartDate DESC",
        )
        assert "where=" in captured[-1]
        assert "page=2" in captured[-1]
        assert "order=" in captured[-1]
    finally:
        xero_core.http_get_json = original


def test_timesheet_where_builder() -> None:
    """_timesheet_where builds StartDate/EndDate/EmployeeID/Status clauses; empty → None."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    assert xero_core._timesheet_where(None, None, None, None) is None

    clause = xero_core._timesheet_where("2026-06-01", "2026-06-30", None, None)
    assert "StartDate >= DateTime(2026, 6, 1)" in clause
    assert "EndDate <= DateTime(2026, 6, 30)" in clause
    assert " && " in clause

    clause2 = xero_core._timesheet_where(None, None, "emp-123", "APPROVED")
    assert 'EmployeeID == Guid("emp-123")' in clause2
    assert 'Status == "APPROVED"' in clause2

    try:
        xero_core._timesheet_where("not-a-date", None, None, None)
        raise AssertionError("expected XeroCliError for a malformed date")
    except xero_core.XeroCliError:
        pass


# ---------------------------------------------------------------------------
# read_payslips — embedded in GET /PayRuns/{id} (no sub-endpoint)
# ---------------------------------------------------------------------------


def test_read_payslips_reads_payrun_detail_embedded() -> None:
    """read_payslips GETs /PayRuns/{id} and returns the embedded Payslips array."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {
        "PayRuns": [
            {
                "PayRunID": "pr-1",
                "Payslips": [
                    {"PayslipID": "ps-1", "FirstName": "Alice", "LastName": "A", "Wages": 2000.0},
                    {"PayslipID": "ps-2", "FirstName": "Bob", "LastName": "B", "Wages": 1500.0},
                ],
            }
        ]
    }
    captured: list[str] = []
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get(
        {"https://api.xero.com/payroll.xro/1.0/PayRuns/pr-1": canned}, captured
    )
    try:
        result = pay.read_payslips({"access_token": "tok"}, "tenant-abc", "pr-1")
        # Must hit the PayRun detail endpoint, NOT a /Payslips sub-path.
        assert captured[-1] == "https://api.xero.com/payroll.xro/1.0/PayRuns/pr-1"
        assert len(result["Payslips"]) == 2
        assert result["PayRunID"] == "pr-1"
        assert result["gross_total"] == round(2000.0 + 1500.0, 2)
    finally:
        xero_core.http_get_json = original


def test_read_payslips_empty_payrun() -> None:
    """read_payslips tolerates a PayRun with no embedded payslips."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {"PayRuns": [{"PayRunID": "pr-9", "Payslips": []}]}
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get({"https://api.xero.com/payroll.xro/1.0/PayRuns/pr-9": canned})
    try:
        result = pay.read_payslips({"access_token": "tok"}, "tenant-abc", "pr-9")
        assert result["Payslips"] == []
        assert result["gross_total"] == 0.0
    finally:
        xero_core.http_get_json = original


# ---------------------------------------------------------------------------
# read_payslip — singular /Payslip/{id}, root key "Payslip" — gross extraction
# ---------------------------------------------------------------------------


def test_read_payslip_uses_singular_path_and_top_level_wages() -> None:
    """read_payslip GETs SINGULAR /Payslip/{id} and prefers top-level Wages for gross."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {
        "Payslip": {
            "PayslipID": "ps-1",
            "Wages": 2000.0,
            "EarningsLines": [
                {"EarningsRateID": "er-1", "RatePerUnit": 50.0, "NumberOfUnits": 38.0},
            ],
        }
    }
    captured: list[str] = []
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get(
        {"https://api.xero.com/payroll.xro/1.0/Payslip/ps-1": canned}, captured
    )
    try:
        result = pay.read_payslip({"access_token": "tok"}, "tenant-abc", "ps-1")
        # SINGULAR path.
        assert captured[-1] == "https://api.xero.com/payroll.xro/1.0/Payslip/ps-1"
        # Root key is the singular "Payslip" object.
        assert result["Payslip"]["PayslipID"] == "ps-1"
        # Top-level Wages preferred over the line sum.
        assert result["gross_earnings"] == 2000.0
    finally:
        xero_core.http_get_json = original


def test_read_payslip_falls_back_to_earnings_lines_rate_times_units() -> None:
    """When no top-level Wages, read_payslip sums RatePerUnit*NumberOfUnits."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {
        "Payslip": {
            "PayslipID": "ps-2",
            "EarningsLines": [
                {"RatePerUnit": 50.0, "NumberOfUnits": 38.0},
                {"RatePerUnit": 10.0, "NumberOfUnits": 2.0},
            ],
        }
    }
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get({"https://api.xero.com/payroll.xro/1.0/Payslip/ps-2": canned})
    try:
        result = pay.read_payslip({"access_token": "tok"}, "tenant-abc", "ps-2")
        assert result["gross_earnings"] == round(50.0 * 38.0 + 10.0 * 2.0, 2)
    finally:
        xero_core.http_get_json = original


def test_read_payslip_falls_back_to_fixed_amount() -> None:
    """When no Wages and no rate/units, read_payslip sums FixedAmount earnings lines."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {
        "Payslip": {
            "PayslipID": "ps-4",
            "EarningsLines": [
                {"EarningsRateID": "er-fixed", "FixedAmount": 1234.56},
            ],
        }
    }
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get({"https://api.xero.com/payroll.xro/1.0/Payslip/ps-4": canned})
    try:
        result = pay.read_payslip({"access_token": "tok"}, "tenant-abc", "ps-4")
        assert result["gross_earnings"] == 1234.56
    finally:
        xero_core.http_get_json = original


def test_read_payslip_empty_earnings() -> None:
    """read_payslip returns gross_earnings=0.0 when EarningsLines is empty and no Wages."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {"Payslip": {"PayslipID": "ps-3", "EarningsLines": []}}
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get({"https://api.xero.com/payroll.xro/1.0/Payslip/ps-3": canned})
    try:
        result = pay.read_payslip({"access_token": "tok"}, "tenant-abc", "ps-3")
        assert result["gross_earnings"] == 0.0
    finally:
        xero_core.http_get_json = original


# ---------------------------------------------------------------------------
# read_employee_pay_template — nested PayTemplate on GET /Employees/{id}
# ---------------------------------------------------------------------------


def test_read_employee_pay_template_nested_field() -> None:
    """read_employee_pay_template GETs /Employees/{id} and reads the nested PayTemplate."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {
        "Employees": [
            {
                "EmployeeID": "emp-1",
                "PayTemplate": {
                    "EarningsLines": [
                        {"EarningsRateID": "er-1", "CalculationType": "USEEARNINGSRATE",
                         "NormalNumberOfUnits": 38.0, "RatePerUnit": 55.0},
                    ]
                },
            }
        ]
    }
    captured: list[str] = []
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get(
        {"https://api.xero.com/payroll.xro/1.0/Employees/emp-1": canned}, captured
    )
    try:
        result = pay.read_employee_pay_template({"access_token": "tok"}, "tenant-abc", "emp-1")
        assert set(result) == {"PayTemplate", "ordinary_earnings_rate"}
        # No /PayTemplate sub-path — plain /Employees/{id}.
        assert captured[-1] == "https://api.xero.com/payroll.xro/1.0/Employees/emp-1"
        assert result["PayTemplate"]["EarningsLines"][0]["RatePerUnit"] == 55.0
        assert result["ordinary_earnings_rate"] == 55.0
    finally:
        xero_core.http_get_json = original


def test_read_employee_pay_template_missing_template() -> None:
    """read_employee_pay_template tolerates an employee with no PayTemplate."""
    import importlib
    xero_core = importlib.import_module("xero_core")

    canned = {"Employees": [{"EmployeeID": "emp-2"}]}
    original = xero_core.http_get_json
    xero_core.http_get_json = _make_fake_http_get({"https://api.xero.com/payroll.xro/1.0/Employees/emp-2": canned})
    try:
        result = pay.read_employee_pay_template({"access_token": "tok"}, "tenant-abc", "emp-2")
        assert result["PayTemplate"] == {}
        assert result["ordinary_earnings_rate"] is None
    finally:
        xero_core.http_get_json = original


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> int:
    test_sg_due_cadence_quarterly_before_cutover()
    test_sg_due_cadence_per_payday_from_cutover()
    test_sg_due_cadence_accepts_date_object()
    test_sg_due_cadence_rejects_bad_date()
    test_quarterly_sg_due_date_all_quarters()
    test_quarterly_sg_due_date_returns_none_for_per_payday()
    test_sg_due_date_quarterly()
    test_sg_due_date_per_payday()
    test_compute_sg_accrual_basic()
    test_compute_sg_accrual_rounding()
    test_compute_sg_accrual_no_verify_flag()
    test_compute_sg_accrual_rejects_bad_rate()
    test_compute_sg_accrual_rejects_bad_earnings()
    test_compute_sg_accrual_default_rate_is_defined()
    test_check_payroll_scopes_all_granted()
    test_check_payroll_scopes_none_granted()
    test_check_payroll_scopes_partial()
    test_check_payroll_scopes_accepts_list()
    test_payrun_preflight_summary_quarterly()
    test_payrun_preflight_summary_per_payday()
    test_cli_payrun_keeps_rows_out_of_stdout()
    test_payrun_preflight_summary_rejects_missing_earnings()
    test_payrun_preflight_summary_embeds_super_fund_usi()
    test_payrun_preflight_summary_honesty_notice_denies_api_super()
    test_payday_super_cutover_is_2026_07_01()
    test_sg_rate_verify_url_is_ato()
    test_required_payroll_scopes_nonempty()
    # New READ scope + API read function tests
    test_check_payroll_read_scopes_read_scopes_accepted()
    test_check_payroll_read_scopes_write_scopes_satisfy_read()
    test_check_payroll_read_scopes_mixed_write_and_read()
    test_check_payroll_read_scopes_no_payroll_scopes()
    test_check_payroll_read_scopes_partial()
    test_check_payroll_read_scopes_accepts_list()
    test_required_payroll_read_scopes_defined()
    test_check_payroll_read_scopes_per_command_granularity()
    test_payslip_gross_fixed_amount_zero_falls_through_to_rate_units()
    test_read_pay_runs_basic()
    test_read_pay_runs_empty()
    test_read_pay_runs_no_fromdate_todate_params()
    test_read_timesheets_basic()
    test_read_timesheets_empty()
    test_read_timesheets_where_page_order_passthrough()
    test_timesheet_where_builder()
    test_read_payslips_reads_payrun_detail_embedded()
    test_read_payslips_empty_payrun()
    test_read_payslip_uses_singular_path_and_top_level_wages()
    test_read_payslip_falls_back_to_earnings_lines_rate_times_units()
    test_read_payslip_falls_back_to_fixed_amount()
    test_read_payslip_empty_earnings()
    test_read_employee_pay_template_nested_field()
    test_read_employee_pay_template_missing_template()
    print("xero payroll tests passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
