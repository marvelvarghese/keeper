// keeper-knowledge KE-2 review: a person or company removed for good is not
// added by the next meeting, whoever made the row and whatever its address had
// become. Before the row goes, a mark is left under the id a meeting would give
// that address: a hash, from which the address cannot be read.

import { executeBatch, type SqlExecutor } from "@saas/db/d1";
import { fills } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { stableUuid } from "../automations/run.js";

/** The id a meeting gives the row for an address or a domain in this database. */
export const keyedRowId = (databaseId: string, key: string): Promise<Uuid> => stableUuid(`knowledge:${databaseId}:${key}`);

/** An address or a domain as a meeting has it: a domain may have been typed as a web address. */
export function plainKey(typed: string): string {
  return typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/^@/, "").replace(/\/.*$/, "");
}

/** Leaves the marks for the rows at and under a page in the trash. Called before they are deleted for good. */
export async function rememberRemoved(executor: SqlExecutor, orgId: string, rootId: string, now: Date = new Date()): Promise<void> {
  const rows = await fills.keysUnder(executor, orgId, rootId);
  for (let i = 0; i < rows.length; i += 50) {
    const marks = await Promise.all(
      rows.slice(i, i + 50).map(async ({ databaseId, key }) => {
        const id = await keyedRowId(databaseId, plainKey(key));
        return fills.fillStatement(orgId, id, fills.ROW_MADE, "", now);
      }),
    );
    await executeBatch(executor, marks);
  }
}
