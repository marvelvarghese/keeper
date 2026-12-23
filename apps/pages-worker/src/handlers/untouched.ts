// KH-4: whether a page is still exactly what one request made: the chat's Undo
// takes away what it added, never what anyone has touched since.

import type { SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import type { Page, PagesRepository } from "@saas/db/pages";

/** Anything of anyone's that hangs on a page: comments, links to it or from its row, who may open it. */
const HANGS_ON = `
  SELECT EXISTS (SELECT 1 FROM kp_comments WHERE org_id = $1 AND page_id = $2)
      OR EXISTS (SELECT 1 FROM kp_links WHERE org_id = $1 AND target_page_id = $2)
      OR EXISTS (SELECT 1 FROM kp_row_relations WHERE org_id = $1 AND (row_id = $2 OR target_row_id = $2))
      OR EXISTS (SELECT 1 FROM kp_row_page_links WHERE org_id = $1 AND (row_id = $2 OR page_id = $2))
      OR EXISTS (SELECT 1 FROM kp_page_grants WHERE org_id = $1 AND page_id = $2)
      OR EXISTS (SELECT 1 FROM kp_page_restrictions WHERE org_id = $1 AND page_id = $2)
      OR EXISTS (SELECT 1 FROM kp_public_links WHERE org_id = $1 AND page_id = $2) AS used`;

/** `made`: the title and the document's version it was made with. Throws when it cannot be told. */
export async function untouched(repo: PagesRepository, executor: SqlExecutor, orgId: Uuid, page: Page, made: { title: string; seq: number }): Promise<boolean> {
  if (page.title !== made.title || page.icon !== null || page.cover !== null || page.hasChildren) return false;
  const doc = await repo.getPageDoc(orgId, page.id as Uuid);
  if (!doc.ok) throw new Error("the page's document could not be read");
  if (doc.value.seq > made.seq) return false;
  const { rows } = await executor.execute<{ used: unknown }>(HANGS_ON, [orgId, page.id]);
  return Number(rows[0]?.used) === 0;
}
