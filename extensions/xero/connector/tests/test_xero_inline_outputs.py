"""MCP response and private-file boundaries, without a Xero connection."""
import base64
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import xero_workflows_mcp as mcp


PERIOD = {"from_date": "2026-01-01", "to_date": "2026-01-31"}
EXPORTS = {
    "xero_export_pnl_tracking": dict(PERIOD, tracking_category_id="sample"),
    "xero_export_account_transactions": PERIOD,
    "xero_export_payments": {},
    "xero_export_aged_receivables": {},
    "xero_export_aged_payables": {},
}
ATTACHMENT = {"action": "download", "kind": "bill", "object_id": "sample", "filename": "original.pdf"}


def call(name, params):
    return mcp.handle_request({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": name, "arguments": params},
    })


class InlineOutputTests(unittest.TestCase):
    def test_catalog_and_direct_calls_reject_output_overrides(self):
        forbidden = {"out_path", "out_dir", "audit_dir", "rules", "snapshots", "out", "file", "path"}
        for tool in mcp.tool_catalog():
            self.assertFalse(forbidden.intersection(tool["inputSchema"]["properties"]), tool["name"])
        self.assertEqual({n for n in mcp.TOOL_SCHEMAS if n.startswith("xero_export_")}, set(EXPORTS))
        cases = {**EXPORTS, "xero_evidence_attachments": ATTACHMENT, "xero_evidence_audit": {},
                 "xero_bills_review": {"invoice_id": "sample"}}
        with patch.object(mcp, "run_command") as run:
            for name, args in cases.items():
                for key in forbidden:
                    with self.subTest(tool=name, key=key):
                        self.assertIn("error", call(name, {**args, key: "caller-path"}))
            self.assertIn("error", call("xero_evidence_audit", {"kinds": ["bill", "--out"]}))
            run.assert_not_called()

    def check_output(self, name, args, content, oversized=False):
        targets = []

        def execute(command):
            path = Path(command[command.index("--out") + 1])
            self.assertIn(path.name, {"attachment", "export.csv"})
            self.assertFalse(path.exists())
            targets.append(path)
            path.write_bytes(content)
            return {"ok": True, "command": command, "stdout_json": {"out": str(path), "ok": True, "count": 1}}

        with patch.object(mcp, "run_command", side_effect=execute):
            reply = call(name, args)
        self.assertEqual(len(targets), 1)
        self.assertFalse(targets[0].parent.exists())
        self.assertNotIn(str(targets[0]), str(reply))
        if oversized:
            self.assertIn("4 MiB", reply["error"]["message"])
            self.assertNotIn("result", reply)
            return
        report = json.loads(reply["result"]["content"][0]["text"])["stdout_json"]
        self.assertEqual(report["byte_count"], len(content))
        self.assertEqual(report["count"], 1)
        if name in EXPORTS:
            self.assertEqual(report["content_csv"].encode(), content)
        else:
            self.assertEqual(base64.b64decode(report["content_base64"]), content)

    def test_all_exports_and_original_attachment(self):
        for name, args in EXPORTS.items():
            with self.subTest(name=name):
                self.check_output(name, args, "item,amount\r\ncafé,5\r\n".encode())
        self.check_output("xero_evidence_attachments", ATTACHMENT, bytes(range(256)))

    def test_size_limit_and_cleanup(self):
        with patch.object(mcp, "MAX_INLINE_BYTES", 4):
            for name, params in [("xero_evidence_attachments", ATTACHMENT), ("xero_export_payments", {})]:
                self.check_output(name, params, b"1234")
                self.check_output(name, params, b"12345", oversized=True)

    def test_audit_and_bill_review(self):
        audit = {"missing_current": [1, 2], "missing_frozen": [3], "missing_total": 3}
        with patch.object(mcp, "run_command", return_value={"ok": True, "stdout_json": audit}) as run:
            call("xero_evidence_audit", {"max_records": 1})
            self.assertNotIn("--out", run.call_args.args[0])
        self.assertEqual(audit["missing_current"], [1])
        self.assertEqual(audit["missing_current_count"], 2)
        self.assertTrue(audit["truncated"])
        self.assertEqual(audit["missing_total"], 3)

        def review(command):
            self.folder = Path(command[command.index("--out-dir") + 1])
            self.folder.mkdir()
            attachment = {"page_images": ["page.jpg"], "path": "sample.pdf", "extracted_text": "sample"}
            return {"ok": True, "stdout_json": {"out_dir": str(self.folder), "attachments": [attachment]}}

        with patch.object(mcp, "run_command", side_effect=review):
            reply = call("xero_bills_review", {"invoice_id": "sample"})
        self.assertFalse(self.folder.exists())
        report = json.loads(reply["result"]["content"][0]["text"])["stdout_json"]
        self.assertEqual(report, {"attachments": [{"extracted_text": "sample"}]})


if __name__ == "__main__":
    unittest.main()