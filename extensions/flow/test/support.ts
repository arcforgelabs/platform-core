import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach } from "vitest";

/** Real temporary folders, removed after each test (the Knowledge pattern: real SQLite, no fakes). */
export function useTempDirs() {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  return { make: (prefix = "flow-test-") => { const d = mkdtempSync(path.join(tmpdir(), prefix)); dirs.push(d); return d; } };
}

/** A real SHA-256 of a test payload. */
export const sha = (payload: string) => createHash("sha256").update(payload).digest("hex");
