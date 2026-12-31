// Flow · Xero sync. An OpenClaw automation script payload: no model, no tokens.
// It reads what changed in Xero through the Xero plugin's xero_changes tool and
// writes it to Flow's book of record with flow_write_work_items. Flow skips a
// record whose hash it already holds, and sends a changed record to its inbox,
// so nothing in Flow is overwritten by a sync.
//
// Create it with:
//   openclaw automations create --every 15m --name "Flow · Xero sync" \
//     --script automations/xero-sync.js --script-tool-budget 200 \
//     --tools "xero_changes,flow_organisations,flow_write_work_items" --session isolated --no-deliver
//
// Each Xero organisation (tenant) writes only to the Flow organisation linked
// to it (flow_add_organisation with xeroTenantId), and keeps its own cursors in
// trigger.state. A cursor moves forward only past records already written, and
// the read starts again from the cursor each run (no page numbers kept between
// runs), so a record edited during a read is never skipped: the worst case is a
// second read, which Flow's hash check makes free. Each run stays inside a call budget.

const KINDS = ["invoices", "bills", "payments", "credit-notes"];
const CALL_BUDGET = 180; // the job is created with --script-tool-budget 200 (the cap)
const prior = (typeof trigger !== "undefined" && trigger && trigger.state) || {};
const tenants = { ...(prior.tenants || {}) };
let calls = 0;
const totals = { pages: 0, created: 0, unchanged: 0, held: 0, settled: 0 };

const cents = (value) => (value === undefined || value === null || value === "" ? undefined : Math.round(Number(value) * 100));
const state = (value) => String(value || "unknown").toLowerCase().slice(0, 40);
const currency = (value) => (/^[A-Z]{3}$/.test(String(value || "")) ? String(value) : undefined);
const drop = (item) => Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined));

function toItem(kind, change) {
  const r = change.record || {};
  const source = { provider: "xero", key: String(change.id), sha256: change.sha256 };
  if (kind === "invoices" || kind === "bills") {
    return drop({ kind: kind === "bills" ? "bill" : "invoice", state: state(r.Status), displayRef: r.InvoiceNumber || undefined,
      currency: currency(r.CurrencyCode), amountCents: cents(r.Total), source });
  }
  if (kind === "payments") {
    return drop({ kind: "payment", state: state(r.Status), displayRef: r.Reference || undefined,
      currency: currency(r.CurrencyCode || (r.Invoice && r.Invoice.CurrencyCode)), amountCents: cents(r.Amount), source });
  }
  return drop({ kind: "credit_note", state: state(r.Status), displayRef: r.CreditNoteNumber || undefined,
    currency: currency(r.CurrencyCode), amountCents: cents(r.Total), source });
}

// A short fixed hash (FNV-1a, two seeds), enough to name a batch.
const fnv = (text) => {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
};

// One second back, because Xero's If-Modified-Since may leave out records stamped in the same second.
const back = (iso) => new Date(Date.parse(iso) - 1000).toISOString();

async function read(kind, since, page) {
  calls++;
  const result = await xero_changes(since ? { kind, since, page } : { kind, page });
  if (!result || result.ok === false || !result.payload) {
    const error = (result && (result.error || result.stderr || (result.payload && result.payload.error))) || "xero_changes failed";
    throw new Error(`Xero read failed for ${kind}: ${String(error).slice(0, 300)}`);
  }
  return result.payload;
}

let orgId = null;
let tenant = null;
let stopped = null;
for (const kind of KINDS) {
  let since = tenant ? (tenants[tenant] || {})[kind] : undefined;
  let page = 1;
  for (;;) {
    if (calls + 3 > CALL_BUDGET) { stopped = "budget"; break; }
    const body = await read(kind, since, page);
    totals.pages++;
    if (!tenant) {
      // The first read names the Xero organisation. Find its Flow books, or stop.
      tenant = String(body.tenant_id || "");
      if (!tenant) throw new Error("Xero did not name the organisation it read.");
      calls++;
      const orgs = (await flow_organisations({})).organisations || [];
      const org = orgs.find((o) => o.xeroTenantId === tenant && o.state === "ready");
      if (!org) throw new Error("No Flow organisation is linked to this Xero organisation. Add one with flow_add_organisation and its xeroTenantId.");
      orgId = org.orgId;
      since = (tenants[tenant] || {})[kind];
      if (since) continue; // read again from this organisation's own cursor
    } else if (String(body.tenant_id || "") !== tenant) {
      throw new Error("The active Xero organisation changed during the run. Nothing more was written.");
    }
    if (body.records && body.records.length) {
      calls++;
      const items = body.records.map((change) => toItem(kind, change));
      // The request ID comes from the items themselves, so a repeated read replays instead of writing twice.
      const receipt = await flow_write_work_items({ orgId, requestId: `xs-${kind}-${fnv(JSON.stringify(items))}`, items });
      for (const o of receipt.outcomes || []) totals[o.outcome] = (totals[o.outcome] || 0) + 1;
    }
    const newest = body.newest_updated_at;
    // Everything up to the newest record on this page is written: the cursor may move there.
    if (newest && (!since || back(newest) > since)) {
      tenants[tenant] = { ...(tenants[tenant] || {}), [kind]: back(newest) };
    }
    if (!body.next_page) break;
    if (newest && (!since || back(newest) > since)) {
      since = back(newest);
      page = 1;
    } else {
      page = body.next_page; // a full page inside one second: step through it
    }
  }
  if (stopped) break;
}

const line = `Flow · Xero sync: ${totals.pages} pages, ${totals.created} new, ${totals.unchanged} unchanged, ${totals.held} to inbox` +
  (stopped ? "; more next run" : "");
// Quiet when nothing is new: notify only when Flow gained records or inbox items.
return totals.created + totals.held > 0 ? { state: { tenants }, notify: line } : { state: { tenants } };
