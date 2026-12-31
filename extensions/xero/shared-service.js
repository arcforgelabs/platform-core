// Detect a legacy listener before changing local credentials.
export const SHARED_PORT = 8796;
export const SHARED_HEALTH_URL = `http://127.0.0.1:${SHARED_PORT}/healthz`;

const PROBE_TIMEOUT_MS = 1500;

/** Probe the shared server. Returns its health payload, or null if nothing answers. */
export async function probeSharedService(url = SHARED_HEALTH_URL, timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const payload = await response.json().catch(() => null);
    // 503 means "starting" or "degraded": a Xero server owns the port either way.
    return payload && payload.server === "xero" ? payload : null;
  } catch {
    return null;
  }
}
