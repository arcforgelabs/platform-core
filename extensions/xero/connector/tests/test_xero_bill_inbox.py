#!/usr/bin/env python3
"""Tests for the unentered-bill inbox helpers. No network."""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
SCRIPTS = ROOT / "extensions" / "xero" / "connector" / "scripts"
sys.path.insert(0, str(SCRIPTS))

RULES_PATH = SCRIPTS.parent / "finance-rules" / "templates" / "default-rules.json"

spec = importlib.util.spec_from_file_location("xero_finance_rules", SCRIPTS / "xero_finance_rules.py")
rules_mod = importlib.util.module_from_spec(spec)
assert spec and spec.loader
sys.modules["xero_finance_rules"] = rules_mod
spec.loader.exec_module(rules_mod)

inbox_spec = importlib.util.spec_from_file_location("xero_bill_inbox", SCRIPTS / "xero_bill_inbox.py")
inbox = importlib.util.module_from_spec(inbox_spec)
assert inbox_spec and inbox_spec.loader
sys.modules["xero_bill_inbox"] = inbox
inbox_spec.loader.exec_module(inbox)


def _text_pdf(text: str) -> bytes:
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 12 Tf 10 100 Td ({escaped}) Tj ET".encode("latin-1")
    objects = [
        b"1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n",
        b"2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n",
        b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n",
        b"4 0 obj<</Length %d>>stream\n" % len(stream) + stream + b"\nendstream\nendobj\n",
        b"5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n",
    ]
    body = b"%PDF-1.1\n" + b"".join(objects)
    return body + b"\n%%EOF\n"


def test_inbox_where_default_draft() -> None:
    assert inbox.inbox_where() == 'Type=="ACCPAY" AND Status=="DRAFT"'
    assert inbox.inbox_where(["DRAFT", "SUBMITTED"]) == (
        'Type=="ACCPAY" AND (Status=="DRAFT" OR Status=="SUBMITTED")'
    )
    try:
        inbox.inbox_where(["PAID"])
    except inbox.BillInboxError:
        return
    raise AssertionError("expected BillInboxError for PAID")


def test_summarize_bill_marks_ocr_untrusted() -> None:
    summary = inbox.summarize_bill(
        {
            "InvoiceID": "inv-1",
            "Type": "ACCPAY",
            "Status": "DRAFT",
            "InvoiceNumber": "SUP-99",
            "Reference": "email",
            "Total": 110.0,
            "HasAttachments": True,
            "DateString": "2026-09-18T00:00:00",
            "Contact": {"ContactID": "c-1", "Name": "Acme Pty Ltd"},
            "LineItems": [{"Description": "Hosting", "AccountCode": "485", "TaxType": "INPUT", "LineAmount": 100}],
        }
    )
    assert summary["invoice_id"] == "inv-1"
    assert summary["contact_name"] == "Acme Pty Ltd"
    assert summary["has_attachments"] is True
    assert summary["xero_ocr_untrusted"] is True
    assert summary["date"] == "2026-09-18"
    assert summary["lines"][0]["account_code"] == "485"


def test_suggest_coding_unmapped_then_account_target() -> None:
    empty = {"mappings": {"account": [], "tax": [], "contact": [], "item": []}}
    miss = inbox.suggest_coding("Acme Pty Ltd", empty)
    assert miss["unmapped"] is True
    assert miss["suggested_line"] is None

    rules = {
        "mappings": {
            "account": [
                {
                    "name": "acme",
                    "aliases": ["Acme Pty Ltd"],
                    "patterns": [],
                    "target": {"account_code": "485", "tax_type": "INPUT"},
                }
            ],
            "tax": [],
            "contact": [],
            "item": [],
        }
    }
    hit = inbox.suggest_coding("Acme Pty Ltd", rules)
    assert hit["unmapped"] is False
    assert hit["suggested_line"]["account_code"] == "485"
    assert hit["suggested_line"]["tax_type"] == "INPUT"
    assert hit["tax"]["strategy"] == "account-target"


def test_pdf_text_and_embedded_jpeg_extract() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        root = Path(temp_dir)
        pdf_path = root / "bill.pdf"
        pdf_path.write_bytes(_text_pdf("ACME INVOICE 99.00"))
        extracted = inbox.extract_attachment(pdf_path, root / "out")
        assert extracted["extracted_text"]
        assert "ACME INVOICE 99.00" in extracted["extracted_text"]
        assert extracted["extract_method"] in {"pdf-tj", "pdftotext", "pdftotext+embedded-jpeg", "pdf-tj+embedded-jpeg"}

        jpeg = b"\xff\xd8\xff" + (b"\x00" * 40) + b"\xff\xd9"
        wrapped = root / "scan.pdf"
        wrapped.write_bytes(b"%PDF-1.1\n" + jpeg + b"\n%%EOF\n")
        images = inbox.extract_attachment(wrapped, root / "scan-out")
        assert images["page_images"]
        assert Path(images["page_images"][0]).read_bytes().startswith(b"\xff\xd8")


def test_bounded_pdf_streams() -> None:
    import zlib
    from unittest import mock

    assert list(inbox._tj_strings(rb"(A \(B\)) Tj")) == ["A (B)"]
    try:
        list(inbox._tj_strings(b"(" + b"A" * (inbox.MAX_LITERAL_BYTES + 1) + b") Tj"))
    except inbox.BillInboxError:
        pass
    else:
        raise AssertionError("Oversized text literal accepted")
    value = b"(invoice) Tj"
    for bits in (zlib.MAX_WBITS, -zlib.MAX_WBITS):
        writer = zlib.compressobj(wbits=bits)
        data = writer.compress(value) + writer.flush()
        assert inbox._maybe_inflate(data, len(value)) == value
        for limit in (0, len(value) - 1):
            try:
                inbox._maybe_inflate(data, limit)
            except inbox.BillInboxError:
                pass
            else:
                raise AssertionError("Oversized stream accepted")
    with tempfile.TemporaryDirectory() as folder, mock.patch.object(inbox.shutil, "which", return_value=None):
        pdf = Path(folder) / "bill.pdf"
        stream = b"stream\n" + zlib.compress(value) + b"\nendstream\n"
        pdf.write_bytes(stream)
        assert inbox._pdf_text(pdf) == ("invoice", "pdf-tj")
        pdf.write_bytes(stream * 2)
        for name, size in [("MAX_INFLATED_BYTES", len(value)), ("MAX_PDF_STREAMS", 1),
                           ("MAX_TEXT_BYTES", 3), ("MAX_PDF_BYTES", len(stream))]:
            with mock.patch.object(inbox, name, size):
                try:
                    inbox._pdf_text(pdf)
                except inbox.BillInboxError:
                    pass
                else:
                    raise AssertionError(f"Missing PDF bound: {name}")

        jpeg = b"\xff\xd8\xff" + bytes(64) + b"\xff\xd9"
        pdf.write_bytes(b"stream\n" + jpeg + b"\nendstream")
        with mock.patch.object(inbox, "MAX_STREAM_BYTES", 32):
            result = inbox.extract_attachment(pdf, Path(folder) / "scan")
            assert result["extracted_text"] is None
            assert "limit" in result["extract_error"]
            assert Path(result["page_images"][0]).read_bytes() == jpeg


def test_image_attachment_is_page_image() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        path = Path(temp_dir) / "receipt.jpg"
        path.write_bytes(b"\xff\xd8\xff\xd9")
        extracted = inbox.extract_attachment(path, Path(temp_dir))
        assert extracted["page_images"] == [str(path)]
        assert extracted["extract_method"] == "image-attachment"


def test_learn_account_mapping_writes_rules() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        rules_path = Path(temp_dir) / "finance-rules.json"
        rules_path.write_text(RULES_PATH.read_text(encoding="utf-8"), encoding="utf-8")
        result = inbox.learn_account_mapping(
            rules_path,
            supplier="Acme Pty Ltd",
            account_code="485",
            tax_type="INPUT",
            contact_name_value="Acme Pty Ltd",
            note="reviewed from PDF",
        )
        assert result["ok"] is True
        payload = json.loads(rules_path.read_text(encoding="utf-8"))
        account = payload["mappings"]["account"][0]
        assert "Acme Pty Ltd" in account["aliases"]
        assert account["target"]["account_code"] == "485"
        assert account["target"]["tax_type"] == "INPUT"
        assert payload["mappings"]["contact"][0]["target"]["name"] == "Acme Pty Ltd"
        assert payload["mappings"]["tax"][0]["target"]["tax_type"] == "INPUT"
        again = inbox.suggest_coding("Acme Pty Ltd", payload)
        assert again["unmapped"] is False


def test_next_steps_cover_missing_pdf_and_unmapped() -> None:
    missing = inbox.next_steps("inv-1", has_attachments=False, unmapped=True)
    assert any("Hubdoc" in step for step in missing)
    assert any("bills learn" in step for step in missing)
    mapped = inbox.next_steps("inv-1", has_attachments=True, unmapped=False)
    assert any("documents update bill" in step for step in mapped)


def main() -> int:
    test_inbox_where_default_draft()
    test_summarize_bill_marks_ocr_untrusted()
    test_suggest_coding_unmapped_then_account_target()
    test_pdf_text_and_embedded_jpeg_extract()
    test_image_attachment_is_page_image()
    test_learn_account_mapping_writes_rules()
    test_next_steps_cover_missing_pdf_and_unmapped()
    print("xero bill inbox tests passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
