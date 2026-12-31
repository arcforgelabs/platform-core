# Xero connector

OpenClaw loads the JavaScript entry point. It calls the Python connector,
which shares the selected tenant, token store and request budget with the CLI.
The MCP wrapper checks tool permissions before forwarding requests. Keep
credentials and organisation-specific mappings outside the plugin directory.

The [API reference list](official-docs.json) records the upstream sources
used to check coverage. Run the connector tests before changing a tool.
