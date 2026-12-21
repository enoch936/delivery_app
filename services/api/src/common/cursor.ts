import { BadRequestException } from "@nestjs/common";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type KeysetCursorRow = Readonly<{ id?: unknown; created_at?: unknown }>;
export type KeysetCursor = Readonly<{ createdAt: string; id: string }>;

/** Opaque cursor for descending (created_at, id) keyset pagination. */
export function encodeKeysetCursor(row: KeysetCursorRow): string {
  if (typeof row.id !== "string" || !UUID_PATTERN.test(row.id)) throw new Error("Cannot encode a pagination cursor without a valid UUID id.");
  const createdAt = row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at));
  if (!Number.isFinite(createdAt.getTime())) throw new Error("Cannot encode a pagination cursor without a valid timestamp.");
  return Buffer.from(JSON.stringify({ t: createdAt.toISOString(), i: row.id }), "utf8").toString("base64url");
}

export function decodeKeysetCursor(raw: string | null | undefined): KeysetCursor | null {
  if (!raw) return null;
  try {
    const decoded = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { t?: unknown; i?: unknown };
    if (typeof decoded.t !== "string" || typeof decoded.i !== "string" || !UUID_PATTERN.test(decoded.i)) throw new Error("invalid cursor");
    const createdAt = new Date(decoded.t);
    if (!Number.isFinite(createdAt.getTime())) throw new Error("invalid cursor time");
    return { createdAt: createdAt.toISOString(), id: decoded.i };
  } catch {
    throw new BadRequestException("Invalid pagination cursor.");
  }
}
