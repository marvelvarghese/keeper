// keeper-release KR-11 (design §12): sign-in history is kept 12 months. Once a
// day in stage and prod (wrangler.template.jsonc) the security events older than
// that are deleted, and the sessions and sign-in codes that are both older and
// expired. A session that still works stays, so nobody is signed out.
//
// Bounded: what one run leaves, the next day's takes.

import { createSqlExecutor } from "@saas/db/d1";
import { createSignInHistoryRepository, SIGN_IN_HISTORY_TABLES, type SignInHistoryTable } from "@saas/db/identity";
import type { Env } from "./env.js";

/** The privacy page states this period: change them together. */
export const SIGN_IN_HISTORY_DAYS = 365;
export const DELETE_BATCH = 1_000;
export const DELETE_MAX_BATCHES = 20;

export interface SignInHistoryRun {
  deleted: Record<SignInHistoryTable, number>;
  /** Tables whose deletion failed; what went before the failure is in `deleted`. */
  failed: SignInHistoryTable[];
}

/** KR-14: the limits on codes look a day back, so a network is of no use after it. */
export const CODE_NETWORK_HOURS = 24;

/** Forgets the client networks of older codes. Answers whether it could. */
export async function clearOldCodeNetworks(env: Env, now: Date): Promise<boolean> {
  if (!env.PLATFORM_DB) throw new Error("PLATFORM_DB is not bound");
  const repo = createSignInHistoryRepository(createSqlExecutor(env.PLATFORM_DB));
  const before = new Date(now.getTime() - CODE_NETWORK_HOURS * 60 * 60 * 1000);
  for (let batch = 0; batch < DELETE_MAX_BATCHES; batch++) {
    const cleared = await repo.clearCodeNetworks(before, DELETE_BATCH);
    if (!cleared.ok) return false;
    if (cleared.value < DELETE_BATCH) break;
  }
  return true;
}

export async function deleteOldSignInHistory(env: Env, now: Date): Promise<SignInHistoryRun> {
  if (!env.PLATFORM_DB) throw new Error("PLATFORM_DB is not bound");
  const repo = createSignInHistoryRepository(createSqlExecutor(env.PLATFORM_DB));
  const before = new Date(now.getTime() - SIGN_IN_HISTORY_DAYS * 24 * 60 * 60 * 1000);
  const run: SignInHistoryRun = { deleted: { identity_security_events: 0, identity_sessions: 0, identity_login_challenges: 0 }, failed: [] };
  for (const table of SIGN_IN_HISTORY_TABLES) {
    for (let batch = 0; batch < DELETE_MAX_BATCHES; batch++) {
      const gone = await repo.deleteBatch(table, { before, now, limit: DELETE_BATCH });
      if (!gone.ok) {
        run.failed.push(table);
        break;
      }
      run.deleted[table] += gone.value;
      if (gone.value < DELETE_BATCH) break;
    }
  }
  return run;
}
