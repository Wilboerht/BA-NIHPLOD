import { createHash } from "crypto";
import { sql } from "@/lib/db";

const memoryReplay = new Map<string, number>();

/**
 * Durable one-time replay guard.
 *
 * Uses PostgreSQL's unique key + conditional upsert so replay protection is
 * shared across processes/restarts. Expired keys are reclaimed atomically.
 */
export async function consumeReplayKey(
  namespace: string,
  value: string,
  ttlMs: number
): Promise<boolean> {
  const key = `${namespace}:${createHash("sha256").update(value).digest("hex")}`;
  if (!process.env.DATABASE_URL) {
    const now = Date.now();
    const expiresAt = now + Math.max(1000, ttlMs);
    const existing = memoryReplay.get(key);
    if (existing && existing > now) return false;
    memoryReplay.set(key, expiresAt);
    return true;
  }
  const expiresAt = new Date(Date.now() + Math.max(1000, ttlMs));
  const rows = await sql<{ key: string }[]>`
    INSERT INTO replay_guard (key, expires_at)
    VALUES (${key}, ${expiresAt})
    ON CONFLICT (key) DO UPDATE
      SET expires_at = EXCLUDED.expires_at
      WHERE replay_guard.expires_at <= NOW()
    RETURNING key
  `;
  return rows.length > 0;
}

export async function cleanupReplayGuard(): Promise<number> {
  if (!process.env.DATABASE_URL) {
    const now = Date.now();
    let removed = 0;
    for (const [key, expiresAt] of memoryReplay) {
      if (expiresAt <= now) {
        memoryReplay.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
  const rows = await sql<{ key: string }[]>`
    DELETE FROM replay_guard WHERE expires_at <= NOW() RETURNING key
  `;
  return rows.length;
}
