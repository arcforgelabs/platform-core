import type { Invoice } from "./ledger.js";

/**
 * Where the plugin reads invoices from. The architecture choice (own store,
 * hosted Flow, or a port of Flow's engines) decides the real source; the
 * screens and tools only use this interface.
 */
export type LedgerSource = {
  /** Whether a data source is set up for this Gateway. */
  status(): Promise<{ connected: boolean; lastSyncAt?: string }>;
  invoices(): Promise<Invoice[]>;
};

/** The source before one is chosen: nothing set up, no invoices. */
export const emptySource: LedgerSource = {
  status: async () => ({ connected: false }),
  invoices: async () => [],
};
