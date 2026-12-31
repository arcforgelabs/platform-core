/**
 * Flow's ledger view: pure functions over the invoices the store holds.
 * No storage, network or clock access here, so the rules are easy to test.
 */

export type InvoiceStatus = "draft" | "submitted" | "authorised" | "paid" | "voided" | "deleted";

/** One sales invoice, in the shape Flow keeps (a copy of the accounting system's record). */
export type Invoice = {
  id: string;
  number: string;
  contact: string;
  status: InvoiceStatus;
  /** Total including tax, in the invoice currency. */
  total: number;
  /** Amount still owed, in the invoice currency. */
  amountDue: number;
  currency: string;
  /** Issue date, YYYY-MM-DD. */
  date: string;
  /** Due date, YYYY-MM-DD, when the invoice has one. */
  dueDate?: string;
  /** Last change in the accounting system, ISO 8601. */
  updatedAt: string;
};

export const VIEWS = ["draft", "awaiting", "overdue", "paid", "void"] as const;
export type View = (typeof VIEWS)[number];

/** True when the invoice is approved and still has money owed. */
function awaiting(invoice: Invoice): boolean {
  return (invoice.status === "authorised" || invoice.status === "submitted") && invoice.amountDue > 0;
}

/** The views an invoice shows in. Overdue invoices also show under Awaiting payment. */
export function viewsOf(invoice: Invoice, today: string): View[] {
  if (invoice.status === "draft") return ["draft"];
  if (invoice.status === "voided" || invoice.status === "deleted") return ["void"];
  if (invoice.status === "paid" || ((invoice.status === "authorised" || invoice.status === "submitted") && invoice.amountDue <= 0)) return ["paid"];
  if (awaiting(invoice)) return invoice.dueDate && invoice.dueDate < today ? ["awaiting", "overdue"] : ["awaiting"];
  return [];
}

export type Summary = {
  counts: Record<View, number>;
  /** Money owed on approved invoices, in cents, per currency. */
  owed: Record<string, number>;
  /** Money owed on overdue invoices, in cents, per currency. */
  overdue: Record<string, number>;
};

const cents = (amount: number) => Math.round(amount * 100);

export function summarise(invoices: readonly Invoice[], today: string): Summary {
  const counts: Record<View, number> = { draft: 0, awaiting: 0, overdue: 0, paid: 0, void: 0 };
  const owed: Record<string, number> = {};
  const overdue: Record<string, number> = {};
  for (const invoice of invoices) {
    const views = viewsOf(invoice, today);
    for (const view of views) counts[view] += 1;
    if (views.includes("awaiting")) owed[invoice.currency] = (owed[invoice.currency] ?? 0) + cents(invoice.amountDue);
    if (views.includes("overdue")) overdue[invoice.currency] = (overdue[invoice.currency] ?? 0) + cents(invoice.amountDue);
  }
  return { counts, owed, overdue };
}

/** Invoices in one view: overdue oldest due first, others newest first. */
export function listView(invoices: readonly Invoice[], view: View, today: string, limit: number): Invoice[] {
  const rows = invoices.filter((invoice) => viewsOf(invoice, today).includes(view));
  rows.sort(view === "overdue" || view === "awaiting"
    ? (a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.number.localeCompare(b.number)
    : (a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number));
  return rows.slice(0, Math.max(0, limit));
}

/** Today's date, YYYY-MM-DD, in the given time zone. */
export function todayIn(timeZone: string | undefined, now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
