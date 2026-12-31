// Support tickets for this box's agent, through the Arc Forge console.
// The box talks only to the console (/api/connector/tickets*), never to a
// support desk. The console finds the box from its Access service token and
// holds the agent's ticket access, which an Owner or Admin sets. This file
// can only narrow it: `limit` in the plugin config is checked here before
// each call, so a box user can give the agent less, never more.

export type Level = "none" | "read" | "write";
export type TicketAccess = {
  own: Level;
  for: Level;
  boxes: Record<string, { opened: Level; for: Level }>;
  anyBox: Level;
  account: Level;
};
export type Ticket = {
  id: string;
  box: string | null;
  originBox: string | null;
  title: string;
  state: "open" | "waiting" | "closed";
  openedName: string;
  source: "console" | "agent";
  created: string;
  updated: string;
};

const RANK: Record<Level, number> = { none: 0, read: 1, write: 2 };
const higher = (a: Level, b: Level): Level => (RANK[b] > RANK[a] ? b : a);
const lower = (a: Level, b: Level): Level => (RANK[b] < RANK[a] ? b : a);
export const atLeast = (have: Level, need: Level) => RANK[have] >= RANK[need];

/** The same rule as the console (ui/worker/ticket-access.ts levelFor). */
export function levelFor(access: TicketAccess, self: string, t: Pick<Ticket, "box" | "originBox">): Level {
  let level = access.account;
  if (t.box) level = higher(level, access.anyBox);
  if (t.originBox === self) level = higher(level, access.own);
  if (t.box === self) level = higher(level, access.for);
  if (t.originBox && t.originBox !== self) level = higher(level, access.boxes[t.originBox]?.opened ?? "none");
  if (t.box && t.box !== self) level = higher(level, access.boxes[t.box]?.for ?? "none");
  return level;
}

/** No `limit` in the config: the console's access as it is. */
export const NO_LIMIT: TicketAccess = { own: "write", for: "write", boxes: {}, anyBox: "write", account: "write" };

/** The level the plugin allows on one ticket: the console's, narrowed by the local limit. */
export function allowed(consoleAccess: TicketAccess, limit: TicketAccess | undefined, self: string, t: Pick<Ticket, "box" | "originBox">): Level {
  const remote = levelFor(consoleAccess, self, t);
  if (!limit) return remote;
  // Named boxes in the limit narrow only themselves; unnamed ones fall back
  // to anyBox and account in the local limit.
  return lower(remote, levelFor(limit, self, t));
}

export type ConsoleClient = { request(method: string, path: string, body?: unknown): Promise<any> };

export class ConsoleError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ConsoleError";
  }
}

export function createConsoleClient(options: { baseUrl: string; clientId: string; clientSecret: string; fetchImpl?: typeof fetch; signal?: AbortSignal; assertInvocationCurrent?: () => void }): ConsoleClient {
  const base = new URL(options.baseUrl);
  if (base.protocol !== "https:") throw new Error("consoleUrl must be https.");
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    async request(method, path, body) {
      const support = method === "POST" && (path === "/api/connector/support/claim" || path === "/api/connector/support/complete");
      if (!support && !/^\/api\/connector\/(tickets|wanted|report)(\/|\?|$)/.test(path)) throw new Error("The connector calls only its own console routes.");
      const url = new URL(path, base.origin);
      const signal = AbortSignal.any([AbortSignal.timeout(20_000), ...(options.signal ? [options.signal] : [])]);
      if (method !== "GET") options.assertInvocationCurrent?.();
      const res = await fetchImpl(url, {
        method,
        redirect: "error",
        signal,
        headers: {
          Accept: "application/json",
          "CF-Access-Client-Id": options.clientId,
          "CF-Access-Client-Secret": options.clientSecret,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status === 204) return null;
      if (support && (res.status !== 200 || path.endsWith("/complete"))) throw new ConsoleError(res.status, "Support job was not accepted.");
      const text = (await res.text()).split(options.clientSecret).join("[redacted]");
      let data: any = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { error: text.slice(0, 200) };
      }
      if (!res.ok) throw new ConsoleError(res.status, typeof data?.error === "string" ? data.error : `The console answered ${res.status}.`);
      return data;
    },
  };
}

export type TicketParams = {
  action: "list" | "get" | "open" | "reply" | "close" | "reopen";
  id?: string;
  title?: string;
  body?: string;
  /** The box the new ticket is for: left out = this box, "none" = the whole account. */
  forBox?: string;
};

export type TicketSessionOrigin = { key: string; id: string; revision: string };

const ID = /^s[0-9a-hjkmnp-tv-z]{9}$/;
const BOX = /^[bc][0-9a-hjkmnp-tv-z]{5}$/;

/** Runs one ticket action. The console checks everything again. */
export async function runTicketAction(client: ConsoleClient, p: TicketParams, limit?: TicketAccess, originSession?: TicketSessionOrigin): Promise<unknown> {
  const wantsOrigin = originSession && (p.action === "open" || p.action === "reply");
  const list = (await client.request("GET", wantsOrigin ? "/api/connector/tickets?session-origin=1" : "/api/connector/tickets")) as { tickets: Ticket[]; access: TicketAccess; box: string; acceptsSessionOrigin?: boolean };
  const self = list.box;
  const provenance = list.acceptsSessionOrigin && originSession ? { originSession } : {};
  const level = (t: Pick<Ticket, "box" | "originBox">) => allowed(list.access, limit, self, t);
  if (p.action === "list") return { box: self, tickets: list.tickets.filter((t) => atLeast(level(t), "read")) };

  if (p.action === "open") {
    const forBox = p.forBox === "none" ? null : (p.forBox ?? self);
    if (forBox !== null && !BOX.test(forBox)) throw new Error("forBox is a box ID, or none.");
    // The agent opens it, so it needs write on its own tickets, and on the target.
    if (!atLeast(level({ box: forBox, originBox: self }), "write") || (forBox !== null && forBox !== self && !atLeast(level({ box: forBox, originBox: null }), "write")))
      throw new Error("This box's settings do not let the agent open that ticket.");
    if (!p.title?.trim() || !p.body?.trim()) throw new Error("Give a title and the details.");
    return client.request("POST", "/api/connector/tickets", { title: p.title.trim(), body: p.body.trim(), box: forBox, ...provenance });
  }

  if (!p.id || !ID.test(p.id)) throw new Error("Give the ticket id (s followed by 9 letters or digits).");
  const known = list.tickets.find((t) => t.id === p.id);
  const lvl = known ? level(known) : "none";
  if (!atLeast(lvl, "read")) throw new Error("No such ticket for this agent.");
  if (p.action === "get") return client.request("GET", `/api/connector/tickets/${p.id}`);
  if (!atLeast(lvl, "write")) throw new Error("This agent may only read this ticket.");
  if (p.action === "reply") {
    if (!p.body?.trim()) throw new Error("Give the reply text.");
    return client.request("POST", `/api/connector/tickets/${p.id}/messages`, { body: p.body.trim(), ...provenance });
  }
  return client.request("PUT", `/api/connector/tickets/${p.id}`, { state: p.action === "close" ? "closed" : "open" });
}
