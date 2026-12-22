import type { SqlExecutor } from "../d1/executor.js";

const MAX_DEPTH = 64;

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
    `WITH RECURSIVE chain(page_id, parent_id, depth) AS (
       SELECT id, parent_id, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
       UNION ALL
       SELECT p.id, p.parent_id, c.depth + 1 FROM chain c JOIN kp_pages p ON p.org_id = $1 AND p.id = c.parent_id
        WHERE c.depth < ${MAX_DEPTH})
     SELECT (SELECT COUNT(*) FROM chain) AS found,
            (SELECT COUNT(*) FROM chain c JOIN kp_page_restrictions r ON r.page_id = c.page_id AND r.org_id = $1) AS restricted,
            (SELECT COUNT(*) FROM kp_pages p LEFT JOIN kp_teamspaces t ON t.org_id = p.org_id AND t.project_id = p.teamspace_id
              WHERE p.org_id = $1 AND p.id = $2 AND p.teamspace_id IS NOT NULL AND t.access IS NOT 'open') AS closed`,
    [orgId, pageId],
  );
  return Number(rows[0]?.found ?? 0) === 0 || Number(rows[0]?.restricted ?? 0) > 0 || Number(rows[0]?.closed ?? 0) > 0;
}
