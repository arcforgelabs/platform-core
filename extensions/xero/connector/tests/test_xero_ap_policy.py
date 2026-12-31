#!/usr/bin/env python3
"""Tests for the AP-policy engine (due dates, terms, approval, frozen period).

Self-contained __main__ runner like the sibling test files. No network.
"""

from __future__ import annotations

import importlib.util
import io
import json
import sys
import tempfile
import warnings
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
MODULE_PATH = ROOT / "extensions" / "xero" / "connector" / "scripts" / "xero_ap_policy.py"
sys.path.insert(0, str(MODULE_PATH.parent))

spec = importlib.util.spec_from_file_location("xero_ap_policy", MODULE_PATH)
ap = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(ap)


def test_compute_due_date_all_term_types() -> None:
    assert ap.compute_due_date("2026-06-08", {"type": "DAYSAFTERBILLDATE", "day": 14}) == "2026-06-22"
    # End of June (30) + 7 days.
    assert ap.compute_due_date("2026-06-08", {"type": "DAYSAFTERBILLMONTH", "day": 7}) == "2026-07-07"
    # 21st of the bill month.
    assert ap.compute_due_date("2026-06-08", {"type": "OFCURRENTMONTH", "day": 21}) == "2026-06-21"
    # 21st of the following month.
    assert ap.compute_due_date("2026-06-08", {"type": "OFFOLLOWINGMONTH", "day": 21}) == "2026-07-21"
    # December → January rollover.
    assert ap.compute_due_date("2026-12-15", {"type": "OFFOLLOWINGMONTH", "day": 5}) == "2027-01-05"
    # Day clamps to the shorter month (Feb has 28 in 2026).
    assert ap.compute_due_date("2026-02-10", {"type": "OFCURRENTMONTH", "day": 31}) == "2026-02-28"


def test_compute_due_date_rejects_bad_terms() -> None:
    for bad in ({"type": "NOPE", "day": 1}, {"type": "DAYSAFTERBILLDATE", "day": "x"}, {"day": 1}):
        try:
            ap.compute_due_date("2026-06-08", bad)
        except ap.APPolicyError:
            continue
        raise AssertionError(f"expected APPolicyError for {bad!r}")


# ---------------------------------------------------------------------------
# resolve_terms — contact-first precedence (schema v2)
# ---------------------------------------------------------------------------

def test_resolve_terms_contact_terms_highest_priority() -> None:
    """Contact Xero PaymentTerms win over everything."""
    contact_terms = {"Bills": {"Day": 7, "Type": "DAYSAFTERBILLDATE"}}
    org_default = {"Bills": {"Day": 30, "Type": "DAYSAFTERBILLDATE"}}
    policy = {
        "payment_terms": {
            "default": {"type": "DAYSAFTERBILLDATE", "day": 14},
        }
    }
    result = ap.resolve_terms(policy, contact_terms=contact_terms, org_default_terms=org_default)
    assert result == {"type": "DAYSAFTERBILLDATE", "day": 7}


def test_resolve_terms_org_default_second_priority() -> None:
    """Org-default terms win when contact terms are absent."""
    org_default = {"Bills": {"Day": 30, "Type": "OFFOLLOWINGMONTH"}}
    policy = {
        "payment_terms": {
            "default": {"type": "DAYSAFTERBILLDATE", "day": 14},
        }
    }
    result = ap.resolve_terms(policy, contact_terms=None, org_default_terms=org_default)
    assert result == {"type": "OFFOLLOWINGMONTH", "day": 30}


def test_resolve_terms_contact_unknown_type_falls_through() -> None:
    """Contact terms with unknown Type fall through to org default."""
    # Unknown Type means we can't use them; fall to org default.
    contact_terms = {"Bills": {"Day": 7, "Type": "BADTYPE"}}
    org_default = {"Bills": {"Day": 21, "Type": "OFFOLLOWINGMONTH"}}
    result = ap.resolve_terms({}, contact_terms=contact_terms, org_default_terms=org_default)
    assert result == {"type": "OFFOLLOWINGMONTH", "day": 21}


def test_resolve_terms_policy_legacy_fallback() -> None:
    """Legacy policy payment_terms used when no Xero terms are provided."""
    policy = {
        "payment_terms": {
            "default": {"type": "DAYSAFTERBILLDATE", "day": 14},
            "by_supplier": {"ATO": {"type": "OFFOLLOWINGMONTH", "day": 21}},
        }
    }
    # With supplier + no Xero terms: legacy by_supplier wins.
    assert ap.resolve_terms(policy, "ATO")["type"] == "OFFOLLOWINGMONTH"
    # No supplier + no Xero terms: legacy default wins.
    assert ap.resolve_terms(policy, "Other")["day"] == 14
    # No Xero terms, no legacy policy: built-in net-14.
    assert ap.resolve_terms({}, None) == ap.DEFAULT_TERMS


def test_resolve_terms_builtin_fallback() -> None:
    """Built-in net-14 when nothing else is configured."""
    assert ap.resolve_terms({}) == ap.DEFAULT_TERMS
    assert ap.resolve_terms({}, contact_terms=None, org_default_terms=None) == ap.DEFAULT_TERMS


def test_resolve_terms_malformed_day_falls_through() -> None:
    """A non-numeric contact Day must not raise; it falls through to org default."""
    contact_terms = {"Bills": {"Day": "not-a-number", "Type": "DAYSAFTERBILLDATE"}}
    org_default = {"Bills": {"Day": 21, "Type": "OFFOLLOWINGMONTH"}}
    result = ap.resolve_terms({}, contact_terms=contact_terms, org_default_terms=org_default)
    assert result == {"type": "OFFOLLOWINGMONTH", "day": 21}
    # Both malformed → built-in net-14, still no raise.
    bad_org = {"Bills": {"Day": None, "Type": "DAYSAFTERBILLDATE"}}
    result2 = ap.resolve_terms({}, contact_terms=contact_terms, org_default_terms=bad_org)
    assert result2 == ap.DEFAULT_TERMS


def test_resolve_terms_accepts_bare_bills_shape() -> None:
    """A bare {Day, Type} (no Bills wrapper) is also accepted."""
    contact_terms = {"Day": 7, "Type": "DAYSAFTERBILLDATE"}
    result = ap.resolve_terms({}, contact_terms=contact_terms)
    assert result == {"type": "DAYSAFTERBILLDATE", "day": 7}


# ---------------------------------------------------------------------------
# effective_frozen_before + is_frozen — Xero lock date source of truth
# ---------------------------------------------------------------------------

def test_effective_frozen_before_returns_most_locking_when_both_set() -> None:
    # Guard must never silently LOOSEN: return max(lock+1, policy frozen_before).
    # Case 1 — lock+1 LATER than policy → lock wins.
    #   lock 2026-01-01 → +1 = 2026-01-02; policy 2025-06-30 → max = 2026-01-02.
    assert ap.effective_frozen_before({"frozen_before": "2025-06-30"}, lock_date="2026-01-01") == "2026-01-02"
    # Case 2 — policy LATER than lock+1 → policy wins (the P2 regression case:
    #   stale lock 2025-04-30 → +1 = 2025-05-01; policy 2026-01-01 → max = 2026-01-01).
    assert ap.effective_frozen_before({"frozen_before": "2026-01-01"}, lock_date="2025-04-30") == "2026-01-01"


def test_effective_frozen_before_single_signal() -> None:
    # Only a lock date → lock+1 (inclusive).
    assert ap.effective_frozen_before({}, lock_date="2026-01-01") == "2026-01-02"
    # Only a policy frozen_before → as-is (exclusive).
    assert ap.effective_frozen_before({"frozen_before": "2026-01-01"}, lock_date=None) == "2026-01-01"


def test_effective_frozen_before_returns_none_when_neither_set() -> None:
    assert ap.effective_frozen_before({}, lock_date=None) is None
    assert ap.effective_frozen_before({}) is None


def test_is_frozen_uses_most_locking_of_both_signals() -> None:
    """A bill between the (stale) lock date and the LATER policy boundary stays frozen."""
    # Stale lock 2025-04-30 (would alone free anything after 2025-04-30) BUT policy
    # frozen_before 2026-01-01 must keep 2025-09-15 frozen — guard must not loosen.
    policy = {"frozen_before": "2026-01-01"}
    assert ap.is_frozen(policy, "2025-09-15", lock_date="2025-04-30") is True
    assert ap.is_frozen(policy, "2025-12-31", lock_date="2025-04-30") is True
    assert ap.is_frozen(policy, "2026-01-01", lock_date="2025-04-30") is False  # policy exclusive boundary
    # Inverse: lock is LATER than policy → lock (inclusive) governs.
    policy2 = {"frozen_before": "2025-06-30"}
    assert ap.is_frozen(policy2, "2026-01-01", lock_date="2026-01-01") is True   # ON lock → frozen
    assert ap.is_frozen(policy2, "2026-01-02", lock_date="2026-01-01") is False  # day after lock


def test_is_frozen_lock_date_is_inclusive() -> None:
    """A Xero lock date is INCLUSIVE: a bill dated ON the lock date IS frozen."""
    policy = {"frozen_before": "2025-06-30"}  # policy fallback ignored when lock set
    # lock_date 2026-01-01: anything on or before it is frozen.
    assert ap.is_frozen(policy, "2025-12-31", lock_date="2026-01-01") is True
    assert ap.is_frozen(policy, "2026-01-01", lock_date="2026-01-01") is True  # ON the lock → frozen
    assert ap.is_frozen(policy, "2026-01-02", lock_date="2026-01-01") is False  # day after → not frozen
    assert ap.is_frozen(policy, "2026-06-01", lock_date="2026-01-01") is False


def test_frozen_before_is_exclusive_but_lock_date_is_inclusive() -> None:
    """Pin the two opposite semantics for the SAME boundary date 2026-01-01."""
    # Policy frozen_before: boundary date is NOT frozen (exclusive).
    assert ap.is_frozen({"frozen_before": "2026-01-01"}, "2026-01-01") is False
    # Xero lock date: same date IS frozen (inclusive).
    assert ap.is_frozen({}, "2026-01-01", lock_date="2026-01-01") is True


def test_is_frozen_lock_date_unset_uses_policy_frozen_before() -> None:
    """No Xero lock date → fall back to policy frozen_before (exclusive)."""
    policy = {"frozen_before": "2026-01-01"}
    assert ap.is_frozen(policy, "2025-12-31") is True
    assert ap.is_frozen(policy, "2026-01-01") is False


def test_is_frozen_neither_set_returns_false() -> None:
    """No lock date, no frozen_before → not frozen."""
    assert ap.is_frozen({}, "2020-01-01") is False
    assert ap.is_frozen({}, "2020-01-01", lock_date=None) is False


def test_approval_decision() -> None:
    policy = {"approval": {"auto_approve_below": 100, "approver": "reviewer", "require_attachment": True}}
    assert ap.approval_decision(policy, 72.70)["auto_approve"] is True
    assert ap.approval_decision(policy, 250.0)["auto_approve"] is False
    assert ap.approval_decision(policy, -50.0)["auto_approve"] is True  # magnitude
    # No threshold configured → never auto-approves.
    assert ap.approval_decision({"approval": {}}, 1.0)["auto_approve"] is False
    assert ap.approval_decision({"approval": {}}, 1.0)["require_attachment"] is True


# ---------------------------------------------------------------------------
# load_ap_policy / validate_ap_policy — schema v1/v2 compat
# ---------------------------------------------------------------------------

def test_load_ap_policy_v1_with_payment_terms_warns_on_stderr() -> None:
    """A v1 file with payment_terms loads successfully but warns to stderr."""
    v1 = {
        "schema_version": 1,
        "frozen_before": "2026-01-01",
        "payment_terms": {"default": {"type": "DAYSAFTERBILLDATE", "day": 14}},
        "approval": {"auto_approve_below": 100, "approver": "reviewer"},
    }
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        json.dump(v1, handle)
        path = handle.name
    # Capture stderr to check the deprecation warning.
    captured = io.StringIO()
    old_stderr = sys.stderr
    sys.stderr = captured
    try:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            loaded = ap.load_ap_policy(path)
    finally:
        sys.stderr = old_stderr
    # Must load (not error).
    assert loaded["frozen_before"] == "2026-01-01"
    assert loaded["payment_terms"]["default"]["day"] == 14
    # Must warn (DeprecationWarning).
    dep_warnings = [w for w in caught if issubclass(w.category, DeprecationWarning)]
    assert dep_warnings, "expected a DeprecationWarning for payment_terms in schema v1 file"
    # Must print to stderr.
    assert "deprecated" in captured.getvalue().lower() or "payment_terms" in captured.getvalue()


def test_load_ap_policy_v2_without_payment_terms_is_clean() -> None:
    """A v2 file without payment_terms loads with no warnings."""
    v2 = {
        "schema_version": 2,
        "approval": {"auto_approve_below": 100, "approver": "reviewer"},
        "tax_defaults": {"au_supplier": "INPUT", "default": "INPUT"},
    }
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        json.dump(v2, handle)
        path = handle.name
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        loaded = ap.load_ap_policy(path)
    dep_warnings = [w for w in caught if issubclass(w.category, DeprecationWarning)]
    assert not dep_warnings, f"unexpected DeprecationWarning for clean v2 file: {dep_warnings}"
    assert loaded["schema_version"] == 2


def test_load_ap_policy_bad_term_type_still_errors_even_with_warning() -> None:
    """A v1 file with invalid payment_terms type must still raise APPolicyError."""
    bad = {"schema_version": 1, "payment_terms": {"default": {"type": "BOGUS", "day": 1}}}
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        json.dump(bad, handle)
        bad_path = handle.name
    try:
        with warnings.catch_warnings(record=True):
            warnings.simplefilter("always")
            ap.load_ap_policy(bad_path)
    except ap.APPolicyError:
        return
    raise AssertionError("expected APPolicyError for bad term type")


def test_load_and_validate_ap_policy() -> None:
    good = {
        "schema_version": 1,
        "frozen_before": "2026-01-01",
        "payment_terms": {"default": {"type": "DAYSAFTERBILLDATE", "day": 14}},
        "approval": {"auto_approve_below": 100, "approver": "reviewer"},
    }
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        json.dump(good, handle)
        path = handle.name
    with warnings.catch_warnings(record=True):
        warnings.simplefilter("always")
        loaded = ap.load_ap_policy(path)
    assert loaded["frozen_before"] == "2026-01-01"
    # Invalid term type must fail validation at load.
    bad = {"payment_terms": {"default": {"type": "BOGUS", "day": 1}}}
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        json.dump(bad, handle)
        bad_path = handle.name
    try:
        with warnings.catch_warnings(record=True):
            warnings.simplefilter("always")
            ap.load_ap_policy(bad_path)
    except ap.APPolicyError:
        return
    raise AssertionError("expected APPolicyError for bad term type")


def main() -> int:
    test_compute_due_date_all_term_types()
    test_compute_due_date_rejects_bad_terms()
    # resolve_terms
    test_resolve_terms_contact_terms_highest_priority()
    test_resolve_terms_org_default_second_priority()
    test_resolve_terms_contact_unknown_type_falls_through()
    test_resolve_terms_policy_legacy_fallback()
    test_resolve_terms_builtin_fallback()
    test_resolve_terms_malformed_day_falls_through()
    test_resolve_terms_accepts_bare_bills_shape()
    # effective_frozen_before + is_frozen
    test_effective_frozen_before_returns_most_locking_when_both_set()
    test_effective_frozen_before_single_signal()
    test_effective_frozen_before_returns_none_when_neither_set()
    test_is_frozen_uses_most_locking_of_both_signals()
    test_is_frozen_lock_date_is_inclusive()
    test_frozen_before_is_exclusive_but_lock_date_is_inclusive()
    test_is_frozen_lock_date_unset_uses_policy_frozen_before()
    test_is_frozen_neither_set_returns_false()
    test_approval_decision()
    # load/validate
    test_load_ap_policy_v1_with_payment_terms_warns_on_stderr()
    test_load_ap_policy_v2_without_payment_terms_is_clean()
    test_load_ap_policy_bad_term_type_still_errors_even_with_warning()
    test_load_and_validate_ap_policy()
    print("xero ap-policy tests passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
