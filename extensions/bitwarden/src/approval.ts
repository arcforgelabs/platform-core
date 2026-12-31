import type { BitwardenAutofillConfig } from "./config.js";

export type ApprovalMemory = Set<string>;

/** The site as the card shows it: a lower-case host name, or "" when the agent gave none we can read. */
export function siteKey(raw: unknown): string {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!v) return "";
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(v) ? v : `https://${v}`).hostname; } catch { return ""; }
}

export function approvalMode(cfg: BitwardenAutofillConfig): "ask" | "off" {
  return cfg.approval ?? ((cfg.mode ?? "agent-access") === "member" ? "ask" : "off");
}

/**
 * The OpenClaw Approve or Deny card before a fill. It shows in every approval surface the
 * Gateway has: the Control UI chat (desktop and phone browser) and chat channels with approval buttons.
 * The fill itself still refuses a tab that is not on this site.
 */
export function approvalFor(cfg: BitwardenAutofillConfig, params: Record<string, unknown>, remembered: ApprovalMemory) {
  if (approvalMode(cfg) === "off") return undefined;
  const site = siteKey(params.site);
  if (site && remembered.has(site)) return undefined;
  return {
    requireApproval: {
      title: site ? `Sign in to ${site} with Bitwarden` : "Sign in with Bitwarden",
      description: site
        ? `The agent asks to fill the Bitwarden login for ${site} in the browser. The agent does not see the password. "Allow always" trusts ${site} until the Gateway restarts.`
        : "The agent asks to fill a Bitwarden login in the browser, but gave no readable site.",
      severity: "warning" as const,
      allowedDecisions: site ? (["allow-once", "allow-always", "deny"] as const) : (["deny"] as const),
      timeoutMs: 600_000,
      onResolution(decision: string) { if (decision === "allow-always" && site) remembered.add(site); },
    },
  };
}
