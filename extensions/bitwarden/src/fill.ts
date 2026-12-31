import { hostMatches, SourceError, type LoginSource } from "./source.js";
import { chooseTarget, connectPage, listPages, type PageDriver } from "./page.js";

export type FillRequest = { site: string; targetId?: string; usernameSelector?: string; passwordSelector?: string };
/** The only thing the agent sees. It never holds the username, the password or a TOTP code. */
export type FillResult =
  | { status: "filled"; site: string; fields: Array<"username" | "password"> }
  | { status: "refused"; reason: string; message: string };

export type FillDeps = {
  source: LoginSource;
  cdpUrl: string;
  /** Tests give a fake tab here. */
  openTab?: (cdpUrl: string, targetId?: string, signal?: AbortSignal) => Promise<PageDriver>;
};

class Refusal extends Error { constructor(readonly reason: string, message: string) { super(message); } }

async function openTab(cdpUrl: string, targetId?: string, signal?: AbortSignal): Promise<PageDriver> {
  return connectPage(chooseTarget(await listPages(cdpUrl, signal), targetId), signal);
}

/** Read the page, ask Bitwarden for one login, and type it into the page. The values stay in this function. */
export async function fillLogin(req: FillRequest, deps: FillDeps, signal?: AbortSignal): Promise<FillResult> {
  let tab: PageDriver | undefined;
  try {
    const site = String(req.site ?? "").trim();
    if (!site) throw new Refusal("bad_request", "Give the site you expect, for example example.com.");
    try { tab = await (deps.openTab ?? openTab)(deps.cdpUrl, req.targetId, signal); }
    catch (e) { throw new Refusal("no_tab", e instanceof Error && /tab|browser/i.test(e.message) ? e.message : "The managed browser tab could not be reached."); }
    let page: URL;
    try { page = new URL(await tab.href()); } catch { throw new Refusal("bad_page", "The tab has no readable address."); }
    if (page.protocol !== "https:") throw new Refusal("not_https", "The page is not HTTPS. The plugin fills only HTTPS pages.");
    const host = page.hostname.toLowerCase();
    if (!hostMatches(host, site)) throw new Refusal("site_mismatch", `The tab is on ${host}, not on the site you gave.`);
    // Find the fields before the request, so the owner gets no approval prompt for a page that cannot take the login.
    const plan = await tab.plan({ username: req.usernameSelector, password: req.passwordSelector });
    if (!plan) throw new Refusal("no_field", "The page has no single visible password field.");
    const login = await deps.source(host, signal);
    if (!login.uris.some((u) => hostMatches(host, u))) throw new Refusal("uri_mismatch", "The Bitwarden login is not saved for this site.");
    const fields: Array<"username" | "password"> = [];
    if (plan.username && login.username) {
      if (!(await tab.type("username", login.username, page.origin))) throw new Refusal("page_changed", "The page changed before the fill.");
      fields.push("username");
    }
    if (!(await tab.type("password", login.password, page.origin))) throw new Refusal("page_changed", "The page changed before the fill.");
    fields.push("password");
    return { status: "filled", site: host, fields };
  } catch (e) {
    if (e instanceof Refusal) return { status: "refused", reason: e.reason, message: e.message };
    if (e instanceof SourceError) return { status: "refused", reason: e.code, message: e.message };
    // Any other error can carry text we did not write. Do not pass it on.
    return { status: "refused", reason: "failed", message: "The fill failed." };
  } finally {
    await tab?.close().catch(() => undefined);
  }
}
