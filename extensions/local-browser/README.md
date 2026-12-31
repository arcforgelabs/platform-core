# Linux Desktop Browser

Use the browser tab already open in the Linux OpenClaw desktop app. The plugin
adds one optional tool that can inspect a page, click at a point, or type into
the focused field. It can also hand the tab to the user for a manual step.
A compatible desktop app performs the actions in WebKit.

Use OpenClaw Gateway 2026.12.4 or newer. Enable `local_browser` in the intended
agent's tool policy alongside its existing tools. The desktop app must include
the matching local browser bridge.

Open a browser tab in the desktop chat and send a message asking the agent to
use that tab. The plugin binds the message to the signed-in desktop connection.
The app checks which tab is visible before each action. The existing `browser`
tool provides Gateway browsing.

## Browser handoff

When the agent reaches sign-in, verification, or another step you need to do,
it can pause and show a card in the assistant's chat response. Open the original tab
from the card, finish the step in WebKit, then select **Return control**.
The agent inspects the tab again before acting. **Skip** ends the handoff
and browser access for that turn. A handoff expires after up to five minutes
and ends if the chat run is stopped or the desktop disconnects.

The card can show one frozen frame of the visible WebKit tab. The full preview
clears when you open the tab. After you return control, the card folds into a
row with a small thumbnail from that preview, when available. The transcript
keeps the completed result with the response that requested it. For recent
handoffs, select the row on the originating desktop connection to open the
original tab. If the tab has closed, the row shows **Tab closed**.

## Ask Agent

Install and enable the ClawHub plugin on the Gateway. Open its Control UI in a
Linux desktop build that supports the Ask Agent bridge. The installed plugin
shows Ask Agent once the selected local tab has finished loading a page.
Confirm a note to attach the marked screenshot to your chat draft.
A compatible WebKit bridge reports failed loads so the toolbar can offer Annotate. Reconnect the desktop after an upgrade to load the
current plugin interface. Browser-only clients continue to use Gateway tabs.

ClawHub releases use the existing `@arcforgelabs/openclaw-robo-local-browser` listing,
which owns the runtime ID. Upgrades keep the `local_browser` tool and its existing policy.
