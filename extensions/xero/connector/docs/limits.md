# Request limits

Run `xero rate status` before a large sync. The CLI and the MCP server use a
shared request budget. If Xero asks you to wait, follow its retry interval.
Check an uncertain write in Xero before retrying it.
