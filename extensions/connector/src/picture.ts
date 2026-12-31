// The agent picture: the console's pixel mascot drawn as a PNG, and what the
// box's own picture is in contract terms.
//
// Drawing rule: the mascot sits small with space
// at the edges, each pixel is a square with a gap of 1 in 8 (the console
// draws 7 px cells at 6 px), and the background is the accent at 10% on a
// clear base, so the picture follows the viewer's light or dark theme.
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { MASCOTS } from "./mascots.js";

export type Picture =
  | { source: "mascot"; mascot: string }
  | { source: "custom"; sha256: string; type: "image/png" | "image/jpeg" | "image/webp"; bytes: number }
  | { source: "remote" }
  | { source: "emoji"; emoji: string }
  | { source: "none" };

const SIZE = 512;
const CELL = 24;
const GAP = 3;
const MARGIN = (SIZE - CELL * 12) / 2; // 112
const ACCENT = [0xff, 0x55, 0x30] as const;
const TINT = Math.round(0.1 * 255);
const DIM = Math.round(0.45 * 255);
// OpenClaw takes up to 2 MiB from the box.
const MAX_BYTES = 2 * 1024 * 1024;
const TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** The mascot as a 512 x 512 RGBA PNG. */
export function mascotPng(name: string): Buffer {
  const rows = MASCOTS[name];
  if (!rows) throw new Error(`unknown mascot ${name}`);
  const px = Buffer.alloc(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) px.set([...ACCENT, TINT], i * 4);
  rows.forEach((row, y) =>
    [...row].forEach((c, x) => {
      if (c !== "#" && c !== "+") return;
      const alpha = c === "#" ? 255 : DIM;
      for (let dy = 0; dy < CELL - GAP; dy++)
        for (let dx = 0; dx < CELL - GAP; dx++) {
          const i = ((MARGIN + y * CELL + dy) * SIZE + MARGIN + x * CELL + dx) * 4;
          // Over the tint: the '+' pixel shows the tint through it.
          px[i + 3] = Math.max(alpha, TINT);
        }
    }),
  );
  const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
  for (let y = 0; y < SIZE; y++) px.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** The identity.avatar value for a mascot: a data URI, so no file is needed. */
export function mascotAvatar(name: string): string {
  return `data:image/png;base64,${mascotPng(name).toString("base64")}`;
}

/**
 * What the box's picture is, in contract terms. `ours` is the avatar value
 * the connector last wrote for a mascot, so that mascot reads back as itself.
 * A workspace file is left out (undefined): the connector does not read the
 * agent's files.
 */
export function describePicture(identity: { avatar?: string; emoji?: string } | undefined, ours?: { avatar: string; mascot: string }): Picture | undefined {
  const avatar = identity?.avatar?.trim();
  if (!avatar) {
    const emoji = identity?.emoji?.trim();
    return emoji && emoji.length <= 16 ? { source: "emoji", emoji } : { source: "none" };
  }
  if (ours && avatar === ours.avatar) return { source: "mascot", mascot: ours.mascot };
  if (/^https?:\/\//i.test(avatar)) return { source: "remote" };
  const m = /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(avatar);
  if (!m) return undefined;
  const type = m[1].toLowerCase();
  const body = Buffer.from(m[2], "base64");
  if (!TYPES.has(type) || body.length === 0 || body.length > MAX_BYTES) return { source: "remote" };
  return { source: "custom", sha256: createHash("sha256").update(body).digest("hex"), type: type as "image/png", bytes: body.length };
}
