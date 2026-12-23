import type { SqlExecutor } from "../d1/executor.js";

/** As far up as the audit log looks for a restriction (pages-worker, unnamed-events.ts). */
const MAX_DEPTH = 200;

/** SQL: whether the page, or one above it, is restricted. Takes SQL for its organization and id. */
export const PAGE_RESTRICTED = (org: string, page: string): string => `EXISTS (
  WITH RECURSIVE chain(org_id, page_id, depth) AS (
    SELECT ${org}, ${page}, 0
    UNION ALL
    SELECT p.org_id, p.parent_id, c.depth + 1 FROM chain c JOIN kp_pages p ON p.org_id = c.org_id AND p.id = c.page_id
     WHERE p.parent_id IS NOT NULL AND c.depth < ${MAX_DEPTH})
  SELECT 1 FROM chain c JOIN kp_page_restrictions r ON r.org_id = c.org_id AND r.page_id = c.page_id)`;

/** SQL: whether it is in a teamspace that is not open to everyone (KT-2). */
export const PAGE_CLOSED = (org: string, page: string): string => `EXISTS (
  SELECT 1 FROM kp_pages q LEFT JOIN kp_teamspaces t ON t.org_id = q.org_id AND t.project_id = q.teamspace_id
   WHERE q.org_id = ${org} AND q.id = ${page} AND q.teamspace_id IS NOT NULL AND t.access IS NOT 'open')`;

/**
 * Whether what a page is called must stay out of something the whole
 * workspace may read: the page or one above it is restricted, it is in a
 * teamspace that is not open to everyone (KT-2), or it is gone
 * and its place is not known. Asked when a webhook is sent (KU-3), since a
 * page can be restricted after its event was written. Throws when the
 * database does.
 */
export async function isPageHidden(executor: SqlExecutor, orgId: string, pageId: string): Promise<boolean> {
  const { rows } = await executor.execute<Record<string, unknown>>(
    `SELECT EXISTS (SELECT 1 FROM kp_pages WHERE org_id = $1 AND id = $2) AS found,
            ${PAGE_RESTRICTED("$1", "$2")} AS restricted,
            ${PAGE_CLOSED("$1", "$2")} AS closed`,
    [orgId, pageId],
  );
  return Number(rows[0]?.found ?? 0) === 0 || Number(rows[0]?.restricted ?? 0) > 0 || Number(rows[0]?.closed ?? 0) > 0;
}
