// keeper-release KR-11 (design §12): the deletion of old sign-in history. These
// are the only statements that delete from the three tables, so what may go is
// written out for each. Nothing references their rows.

import type { SqlExecutor } from "../d1/executor.js";
import type { IdentityResult } from "./types.js";

export const SIGN_IN_HISTORY_TABLES = ["identity_security_events", "identity_sessions", "identity_login_challenges"] as const;
export type SignInHistoryTable = (typeof SIGN_IN_HISTORY_TABLES)[number];

export interface SignInHistoryBatch {
  /** Rows from before this may go. */
  before: Date;
  /** A session or a code goes only if it had expired by now: one that still works stays, however old. */
  now: Date;
  limit: number;
}

export interface SignInHistoryRepository {
  /** Deletes up to `limit` of a table's old rows, oldest first. Answers how many went. */
  deleteBatch(table: SignInHistoryTable, batch: SignInHistoryBatch): Promise<IdentityResult<number>>;
  /** KR-14: forgets which networks asked for codes before `before`, up to `limit` rows. Answers how many. */
  clearCodeNetworks(before: Date, limit: number): Promise<IdentityResult<number>>;
}

function statement(table: SignInHistoryTable, { before, now, limit }: SignInHistoryBatch): { text: string; params: unknown[] } {
  switch (table) {
    case "identity_security_events":
      return {
        text: `DELETE FROM identity_security_events WHERE id IN (
                 SELECT id FROM identity_security_events
                 WHERE occurred_at < $1
                 ORDER BY occurred_at LIMIT $2)
               RETURNING 1 AS gone`,
        params: [before.toISOString(), limit],
      };
    case "identity_sessions":
      return {
        text: `DELETE FROM identity_sessions WHERE id IN (
                 SELECT id FROM identity_sessions
                 WHERE created_at < $1 AND expires_at < $2
                 ORDER BY created_at LIMIT $3)
               RETURNING 1 AS gone`,
        params: [before.toISOString(), now.toISOString(), limit],
      };
    case "identity_login_challenges":
      return {
        text: `DELETE FROM identity_login_challenges WHERE id IN (
                 SELECT id FROM identity_login_challenges
                 WHERE created_at < $1 AND expires_at < $2
                 ORDER BY created_at LIMIT $3)
               RETURNING 1 AS gone`,
        params: [before.toISOString(), now.toISOString(), limit],
      };
  }
}

export function createSignInHistoryRepository(executor: SqlExecutor): SignInHistoryRepository {
  return {
    async deleteBatch(table, batch) {
      try {
        const { text, params } = statement(table, batch);
        const { rowCount } = await executor.execute(text, params);
        return { ok: true, value: rowCount };
      } catch {
        return { ok: false, error: { kind: "internal", message: "Failed to delete old sign-in history" } };
      }
    },

    async clearCodeNetworks(before, limit) {
      try {
        // By the index that holds only the rows with a network: a day or two of codes, not a year.
        const { rowCount } = await executor.execute(
          `UPDATE identity_login_challenges SET client_network = NULL WHERE id IN (
             SELECT id FROM identity_login_challenges WHERE client_network > '' AND +created_at < $1 LIMIT $2)
           RETURNING 1 AS cleared`,
          [before.toISOString(), limit],
        );
        return { ok: true, value: rowCount };
      } catch {
        return { ok: false, error: { kind: "internal", message: "Failed to clear the networks of old codes" } };
      }
    },
  };
}
