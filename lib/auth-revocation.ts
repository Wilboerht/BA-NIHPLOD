import { sql } from "@/lib/db";

export interface AuthRevocationStore {
  insertBlacklist(jti: string, expiresAt: Date): Promise<void>;
  upsertTask(jti: string, expiresAt: Date, error: string): Promise<void>;
  deleteTask(jti: string): Promise<void>;
}

const defaultStore: AuthRevocationStore = {
  async insertBlacklist(jti, expiresAt) {
    await sql`
      INSERT INTO token_blacklist (jti, exp_at)
      VALUES (${jti}, ${expiresAt})
      ON CONFLICT (jti) DO NOTHING
    `;
  },
  async upsertTask(jti, expiresAt, error) {
    await sql`
      INSERT INTO auth_revocation_tasks (jti, exp_at, last_error)
      VALUES (${jti}, ${expiresAt}, ${error.slice(0, 500)})
      ON CONFLICT (jti) DO UPDATE SET
        exp_at = EXCLUDED.exp_at,
        attempts = 0,
        last_error = EXCLUDED.last_error,
        dead_lettered_at = NULL,
        updated_at = NOW()
    `;
  },
  async deleteTask(jti) {
    await sql`DELETE FROM auth_revocation_tasks WHERE jti = ${jti}`;
  },
};

export async function revokeAuthTokenWithStore(
  jti: string,
  expiresAt: Date,
  store: AuthRevocationStore
): Promise<{ success: boolean; error?: string }> {
  try {
    await store.insertBlacklist(jti, expiresAt);
    await store.deleteTask(jti);
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await store.upsertTask(jti, expiresAt, message);
    } catch (queueError) {
      return {
        success: false,
        error: queueError instanceof Error ? queueError.message : String(queueError),
      };
    }
    return { success: false, error: message };
  }
}

export async function revokeAuthToken(jti: string, expiresAt: Date) {
  return revokeAuthTokenWithStore(jti, expiresAt, defaultStore);
}

export async function retryAuthRevocationTasks(limit = 20): Promise<{
  revoked: number;
  failed: number;
  expired: number;
  deadLettered: number;
}> {
  const rows = await sql`
    SELECT jti, exp_at, attempts
    FROM auth_revocation_tasks
    WHERE dead_lettered_at IS NULL
      AND attempts < 10
    ORDER BY created_at ASC
    LIMIT ${Math.min(Math.max(limit, 1), 100)}
  `;
  let revoked = 0;
  let failed = 0;
  let expired = 0;
  let deadLettered = 0;

  for (const row of rows) {
    if (row.exp_at <= new Date()) {
      await sql`DELETE FROM auth_revocation_tasks WHERE jti = ${row.jti}`;
      expired++;
      continue;
    }
    try {
      await defaultStore.insertBlacklist(row.jti, row.exp_at);
      await defaultStore.deleteTask(row.jti);
      revoked++;
    } catch (error) {
      const attempts = Number(row.attempts) + 1;
      const dead = attempts >= 10;
      await sql`
        UPDATE auth_revocation_tasks
        SET attempts = ${attempts},
            last_error = ${String(error).slice(0, 500)},
            dead_lettered_at = ${dead ? new Date() : null},
            updated_at = NOW()
        WHERE jti = ${row.jti}
      `;
      failed++;
      if (dead) deadLettered++;
    }
  }

  return { revoked, failed, expired, deadLettered };
}
