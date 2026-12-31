# Tool shelf

The tool shelf keeps an agent’s tools together. When an update starts, the agent keeps using the old set until the new one is ready.

The [tests](../../.github/workflows/tool-shelf.yml) install sample tools in a temporary folder. They check that each file has the right owner and access rules. They also check that an update can run twice without changing the result.

To run all 11 tests, choose **Tool shelf** in **Actions** and select **Run workflow**.
