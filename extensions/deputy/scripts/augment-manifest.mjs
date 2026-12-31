import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = join(root, "openclaw.plugin.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const packagePath = join(root, "package.json");
const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));

const tools = manifest.contracts?.tools ?? [];
manifest.toolMetadata = Object.fromEntries(
  tools.map((name) => [
    name,
    {
      profiles: ["coding", "full"],
      replaySafe: name === "deputy_status",
      sideEffecting: name !== "deputy_status",
    },
  ]),
);

manifest.skills = ["./skills"];
manifest.configContracts = {
  secretInputs: {
    paths: [
      {
        path: "apiToken",
        ownerKind: "capability",
        expected: "string",
      },
    ],
  },
};
manifest.uiHints = {
  apiToken: {
    label: "Deputy API token",
    sensitive: true,
    help: "Permanent token from the install's OAuth clients page. Store it as a SecretRef; never paste it into chat, git, or shell history.",
  },
  installHost: {
    label: "Install host",
    help: "Tenant host only, for example acme.au.deputy.com. Do not include https://, a path, a port, or once.deputy.com.",
  },
  maxRequestsPerMinute: {
    label: "Max requests per minute",
    help: "Local governor cap. Default 60, hard-capped at 120. Deputy does not publish a numeric vendor rate limit; retry-after and x-ratelimit-* are honoured when present.",
  },
  timezone: {
    label: "Timezone",
    help: "IANA timezone for this install. Optional; no regional default. Use timestamps with explicit UTC offsets.",
  },
};

writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

packageJson.files = ["lib", "openclaw.plugin.json", "README.md", "skills", "LICENSE"];
writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
