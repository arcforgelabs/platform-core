import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = join(root, "openclaw.plugin.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

manifest.skills = ["./skills"];
manifest.configContracts = {
  secretInputs: {
    paths: ["member.clientId", "member.clientSecret", "member.masterPassword"].map((path) => ({ path, ownerKind: "capability", expected: "string" })),
  },
};
const toolNames = Array.isArray(manifest.contracts?.tools) ? manifest.contracts.tools : [];
manifest.toolMetadata = Object.fromEntries(toolNames.map((name) => [name, { profiles: ["coding", "messaging"] }]));

manifest.uiHints = {
  mode: { label: "Approval mode", help: "agent-access: the owner approves each login on their computer. member: the claw's own Bitwarden member, for unattended jobs." },
  cdpUrl: { label: "Browser DevTools address", help: "The managed browser profile on this box. Loopback only." },
  "agentAccess.command": { label: "aac command", help: "Path of the Bitwarden Agent Access CLI." },
  "agentAccess.relayUrl": { label: "Agent Access relay", help: "Optional wss:// relay. Leave empty for the aac default." },
  "member.command": { label: "bw command", help: "Path of the Bitwarden CLI." },
  "member.serverUrl": { label: "Bitwarden server", help: "Optional https:// server for an EU or self-hosted vault." },
  "member.clientId": { label: "Member API client_id", sensitive: true, help: "Store it as a SecretRef." },
  "member.clientSecret": { label: "Member API client_secret", sensitive: true, help: "Store it as a SecretRef." },
  "member.masterPassword": { label: "Member master password", sensitive: true, help: "Store it as a SecretRef. Never paste it into chat." },
};

writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
