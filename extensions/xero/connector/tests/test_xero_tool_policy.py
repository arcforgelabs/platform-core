"""Tool boundaries for OpenClaw agent policies. No live Xero connection."""
import sys
from pathlib import Path
from unittest.mock import patch

import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import xero_mcp as mcp
import xero_workflows_mcp as workflows


class ToolPolicyTests(unittest.TestCase):
    def test_official_index_only_routes_reviewed_reads(self):
        for cached in (False, True):
            with self.subTest(cached=cached):
                self.check_index(cached)

    def check_index(self, cached):
        official = mcp.Backend("xero-official", [], "test")
        tools = [{"name": n} for n in ("list-invoices", "create-invoice", "list-new")]
        official.tools = [] if cached else tools
        official.status = "starting" if cached else "up"
        with (
            patch.multiple(mcp, _backends=[official], _tool_index={}, _started=True, _refusal=None),
            patch.object(mcp._catalog, "tools", return_value=tools),
        ):
            mcp._rebuild_tool_index()
            assert set(mcp._tool_index) == {"list-invoices"}
            assert {t["name"] for t in mcp._merged_tools()} == {"list-invoices", "xero_backends"}
            with patch.object(official, "request") as request:
                for name in ("create-invoice", "list-new"):
                    msg = {"id": 1, "method": "tools/call", "params": {"name": name}}
                    assert mcp._handle(msg)["error"]["code"] == -32601
                request.assert_not_called()

    def test_browser_reconciliation_is_guidance_only(self):
        retired = "xero_reconcile_cdp"
        self.assertNotIn(retired, {tool["name"] for tool in workflows.tool_catalog()})
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(workflows.XeroPluginMcpError, "Unknown tool"):
                workflows.build_cli_command(retired, {"action": "apply"}, Path(temp))

    def test_preview_and_apply_are_separate_capabilities(self):
        cases = [
            ("xero_documents_create", {"kind": "bill", "payload": {}}),
            ("xero_documents_update", {"kind": "invoice", "identifier": "sample"}),
            ("xero_documents_action", {"kind": "invoice", "action": "email", "identifier": "sample"}),
            ("xero_reference_upsert", {"kind": "contact", "payload": {}}),
            ("xero_prework_create", {"kind": "payment", "payload": {}}),
        ]
        for name, params in cases:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temp:
                self.check_preview(name, params, Path(temp))

    def check_preview(self, name, params, tmp_path):
        preview = name + "_preview"
        catalog = {tool["name"]: tool["inputSchema"]["properties"] for tool in workflows.tool_catalog()}
        assert not {"apply", "preflight_report", "confirm_apply_without_preflight"} & catalog[preview].keys()
        assert "confirm_apply_without_preflight" not in catalog[name]
        build = workflows.build_cli_command
        assert "--apply" not in build(preview, params, tmp_path)
        apply = dict(params, apply=True, preflight_report="report.json")
        for tool, inputs in [
            (preview, apply), (preview, dict(params, actor="--apply")),
            (name, dict(params, apply=True)), (name, dict(apply, confirm_apply_without_preflight=True)),
        ]:
            with self.assertRaises(workflows.XeroPluginMcpError):
                build(tool, inputs, tmp_path)
        command = build(name, apply, tmp_path)
        assert "--apply" in command
        assert command[command.index("--preflight-report") + 1] == "report.json"


if __name__ == "__main__":
    unittest.main()
