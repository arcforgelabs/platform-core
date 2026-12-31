/** The page side of a fill, over the managed browser's DevTools port on loopback. Values go only into Input.insertText. */
export type FieldPlan = { username: boolean; password: true };
export type PageDriver = {
  /** The tab's current address. */
  href(): Promise<string>;
  /** Find and mark the fields. Returns null when the page has no usable password field. */
  plan(selectors: { username?: string; password?: string }): Promise<FieldPlan | null>;
  /** Focus one marked field, clear it and type the text, only if the page origin is still `origin`. */
  type(field: "username" | "password", text: string, origin: string): Promise<boolean>;
  close(): Promise<void>;
};

type Target = { id: string; type: string; url: string; webSocketDebuggerUrl?: string };

export async function listPages(cdpUrl: string, signal?: AbortSignal): Promise<Target[]> {
  const res = await fetch(`${cdpUrl}/json/list`, { signal, redirect: "error" });
  if (!res.ok) throw new Error("The managed browser did not answer.");
  const all = (await res.json()) as Target[];
  return all.filter((t) => t.type === "page" && !!t.webSocketDebuggerUrl);
}

/** A tab is chosen by its target id. With no id, there must be exactly one tab. */
export function chooseTarget(pages: Target[], targetId?: string): Target {
  if (targetId) { const t = pages.find((p) => p.id === targetId); if (!t) throw new Error("No open tab has that id."); return t; }
  if (pages.length !== 1) throw new Error("More than one tab is open. Give the tab id.");
  return pages[0];
}

const MARK = "data-oc-bw-fill";

/** Runs in the page. It takes only selectors and a mark, never a value. */
function planScript(mark: string, sel: { username?: string; password?: string }): string {
  return `(() => {
    const M = ${JSON.stringify(MARK)}, K = ${JSON.stringify(mark)}, S = ${JSON.stringify(sel)};
    document.querySelectorAll('[' + M + ']').forEach((e) => e.removeAttribute(M));
    const shown = (e) => e && !e.disabled && !e.readOnly && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const one = (q) => { const l = Array.from(document.querySelectorAll(q)).filter(shown); return l.length === 1 ? l[0] : null; };
    const pw = S.password ? one(S.password) : (Array.from(document.querySelectorAll('input[type=password]')).filter(shown)[0] || null);
    if (!pw || pw.type !== 'password') return null;
    let user = S.username ? one(S.username) : null;
    if (!S.username) {
      const scope = pw.form || document;
      const cands = Array.from(scope.querySelectorAll('input')).filter((e) => shown(e) && ['text', 'email', 'tel', ''].includes(e.type));
      user = cands.find((e) => /username|email/.test(e.autocomplete || '')) || cands.filter((e) => e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING).pop() || null;
    }
    pw.setAttribute(M, K + '-password');
    if (user) user.setAttribute(M, K + '-username');
    return { username: !!user, password: true };
  })()`;
}

function focusScript(mark: string, field: string, origin: string): string {
  return `(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return false;
    const e = document.querySelector('[${MARK}="' + ${JSON.stringify(`${mark}-${field}`)} + '"]');
    if (!e) return false;
    e.focus(); if (e.select) e.select(); return document.activeElement === e;
  })()`;
}

export async function connectPage(target: Target, signal?: AbortSignal): Promise<PageDriver> {
  const ws = new WebSocket(target.webSocketDebuggerUrl!);
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("The tab could not be reached.")); });
  let next = 1; const waiting = new Map<number, (m: any) => void>();
  ws.onmessage = (ev) => {
    const reply = JSON.parse(String(ev.data));
    const id = reply?.id;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return;
    const complete = waiting.get(id);
    if (typeof complete !== "function") return;
    waiting.delete(id);
    complete(reply);
  };
  const send = (method: string, params: Record<string, unknown>) => new Promise<any>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const id = next++; const timer = setTimeout(() => { waiting.delete(id); reject(new Error("The tab did not answer.")); }, 15_000);
    waiting.set(id, (m) => { clearTimeout(timer); m.error ? reject(new Error("The tab refused the step.")) : resolve(m.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true }))?.result?.value;
  const mark = crypto.randomUUID();
  return {
    href: async () => String(await evaluate("location.href")),
    plan: async (sel) => (await evaluate(planScript(mark, sel))) ?? null,
    async type(field, text, origin) {
      if (!(await evaluate(focusScript(mark, field, origin)))) return false;
      await send("Input.insertText", { text });
      return true;
    },
    async close() { try { await evaluate(`document.querySelectorAll('[${MARK}]').forEach((e) => e.removeAttribute('${MARK}'))`); } catch { /* the tab can be gone */ } ws.close(); },
  };
}
