import { type DesktopDownloads, DOWNLOADS, WARP } from '@/lib/downloads'

export function computerSetupPrompt(
  url: string,
  canApprove: boolean,
  desktop: DesktopDownloads
) {
  const publicUbuntu = `Use the public x64 package at ${desktop.publicUbuntu.href}. Verify it against SHA256SUMS-linux-native from ${desktop.publicUbuntu.installGuide}. Open Arc Forge OpenClaw Desktop after installation.`
  const ubuntu = desktop.staff
    ? `For Arc Chromium Desktop on Ubuntu 26.04 x64, sign in to GitHub with Platform access and install Google Chrome Stable first. Download ${desktop.ubuntu.href} and verify it against SHA256SUMS from ${desktop.ubuntu.installGuide}. Without Platform access, use this alternative instead. ${publicUbuntu}`
    : publicUbuntu

  return `Help me set up this computer for Arc Forge. The existing agent's Gateway is ${url}.

1. Check the host OS, CPU architecture, and existing installs. Ask whether I want chat access or to pair this computer as a node if my goal is unclear. Reuse working installs and saved profiles.
2. On the host OS, install or open Cloudflare One from ${WARP.href}. Choose Zero Trust, enter the team ${WARP.team}, and let me sign in with my Arc Forge account. Verify this computer can reach the Gateway above. Pause for login, permissions, or administrator prompts. For browser-only chat, open the Gateway above in the browser, check that chat loads, and stop here.
3. Open the Console download links in my signed-in browser. Let me sign in if needed. Choose the install for your platform and goal. For desktop packages, stop if the checksum is missing or does not match.
   - Windows desktop: For chat on x64 Windows, download Arc Forge Desktop from ${desktop.windows.href}. This prerelease is unsigned and requires WebView2. Verify the ZIP against SHA256SUMS-windows from ${desktop.windows.installGuide}. Stop if verification fails. Extract the entire ZIP, run ArcForgeOpenClaw.exe and add the Gateway above in Connection Settings. Keep Windows security protections enabled.
   - Windows node: Only for device access, install Windows Companion from ${DOWNLOADS.windowsNode.href} on x64 Windows. For ARM64, use the matching installer from the official repository's releases. In the setup wizard, connect to the existing Gateway above. Use the app's node connection for Windows device access.
   - Ubuntu desktop: ${ubuntu} From the download folder, install only the chosen package with sudo apt install ./<filename> using its exact verified name. Open the chosen desktop and add the Gateway above in Connection Settings.
   - macOS node: Download the latest stable OpenClaw disk image from ${desktop.mac.href}. Verify its SHA-256 on ${desktop.mac.installGuide} before installing it. If I only want chat, use browser chat in step 2. For device access, configure the app in step 5.
4. For chat on Arc Forge Desktop, confirm the app opens the existing Gateway, then stop. Node access lets the agent use supported capabilities on this computer and requires its own pairing.
5. If I asked for node access, start node mode in Windows Companion. On macOS, open the menu bar app, go to Settings > Connection, and connect to the existing Gateway in Remote mode to register the Mac as a node. Follow https://docs.openclaw.ai/remote. On Linux, use the separate OpenClaw node host with a setup link issued by the Gateway owner. Follow https://docs.openclaw.ai/nodes/node-host for the installed CLI version.
6. In Arc Forge Console, open Agents > More ways to add an agent > Connect a computer and select the Gateway above. ${canApprove ? 'Start the node connection, then ask me to verify and approve the expected device under Waiting for approval. The optional Connect this computer button opens a 10-minute window that automatically approves a single new request without device review. Leave that window closed for manual approval.' : 'Start the node connection and ask an Owner or Admin to verify and approve this computer under Waiting for approval.'} Use Check again and confirm the expected device is Online under Connected computers.

Keep passwords, tokens, and setup links out of chat and logs. Ask me to enter them in the app when needed. Preserve existing Gateway settings, local permissions, and approvals. Report which installer and version you used, what worked, and any step still waiting for me.`
}
