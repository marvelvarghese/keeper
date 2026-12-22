// KT-2 review: events about a page of a closed or private teamspace carry no
// title, file name, property name or other words of the page. Workspace owners
// and admins read the audit log and webhooks send it on, and neither need be
// in the teamspace. Every event pages-worker writes about a page goes through
// here; ids stay, so its people can still find what an entry is about.

import type { SqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";

type EventInput = Parameters<ReturnType<typeof createEventsRepository>["appendEventWithAudit"]>[0];

/**
 * The section an event's page is in, or the page to look it up by.
 * `restricted`: said by who deletes a page for good, asked before it is gone.
 */
export type EventPlace = { teamspaceId: string | null; restricted?: boolean } | { pageId: string };

export const UNNAMED = "In a teamspace";
export const UNNAMED_RESTRICTED = "A restricted page";

/**
 * KT-5: true when the page or one above it is restricted, or when that cannot
 * be told. Settings → Audit log shows owners and admins every entry, and a
 * restricted page is not theirs to read unless it is shared with them. An
 * entry written before the page was restricted keeps its words. `below`: also
 * when a page under it is, for what is said about everything in it.
 */
export async function isRestricted(executor: SqlExecutor, orgId: string, pageId: string, below = false): Promise<boolean> {
  try {
    const { rows } = await executor.execute<Record<string, unknown>>(
      `WITH RECURSIVE chain(id, parent_id, depth) AS (
         SELECT id, parent_id, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
         UNION ALL
         SELECT p.id, p.parent_id, c.depth + 1 FROM chain c JOIN kp_pages p ON p.org_id = $1 AND p.id = c.parent_id
          WHERE c.depth < 200),
       sub(id) AS (
         SELECT id FROM kp_pages WHERE org_id = $1 AND id = $2 AND $3 = 1
         UNION
         SELECT p.id FROM kp_pages p JOIN sub ON p.org_id = $1 AND p.parent_id = sub.id)
       SELECT COUNT(*) AS n FROM kp_page_restrictions r WHERE r.org_id = $1 AND (r.page_id IN (SELECT id FROM chain) OR r.page_id IN (SELECT id FROM sub))`,
      [orgId, pageId, below ? 1 : 0],
    );
    return Number(rows[0]?.n ?? 0) > 0;
  } catch {
    return true;
  }
}

/** True when names are left out: a closed or private teamspace, or one that cannot be read. */
export async function isUnnamed(executor: SqlExecutor, orgId: string, place: EventPlace): Promise<boolean> {
  if ("teamspaceId" in place && place.teamspaceId === null) return false;
  const byPage = "pageId" in place;
  try {
    const { rows } = await executor.execute<Record<string, unknown>>(
      byPage
        ? `SELECT p.teamspace_id AS section, t.access FROM kp_pages p
             LEFT JOIN kp_teamspaces t ON t.org_id = p.org_id AND t.project_id = p.teamspace_id
            WHERE p.org_id = $1 AND p.id = $2`
        : `SELECT project_id AS section, access FROM kp_teamspaces WHERE org_id = $1 AND project_id = $2`,
      [orgId, byPage ? place.pageId : place.teamspaceId],
    );
    const row = rows[0];
    if (!row) return true;
    return row.section !== null && row.access !== "open";
  } catch {
    return true;
  }
}

/** The event with the page's words taken out. */
function withoutNames(input: EventInput, instead: string): EventInput {
  const payload: Record<string, unknown> = { ...input.event.payload };
  // Null, as webhooks are told a name they may not have.
  for (const key of ["title", "name"]) if (key in payload) payload[key] = null;
  return {
    ...input,
    event: { ...input.event, subjectName: instead, payload },
    audit: { ...input.audit, description: `${instead}: ${input.event.type.replaceAll(".", " ").replaceAll("_", " ")}` },
  };
}

/** Appends an event about a page (or its file, comment or export), named only where everyone in the workspace may know the name. */
export async function appendEventAboutPage(executor: SqlExecutor, place: EventPlace, input: EventInput) {
  const { orgId, subjectKind, subjectId } = input.event;
  const pageId = "pageId" in place ? place.pageId : subjectKind === "page" ? subjectId : null;
  const [unnamed, restricted] = await Promise.all([
    isUnnamed(executor, orgId, place),
    ("restricted" in place && place.restricted) || (pageId !== null && isRestricted(executor, orgId, pageId)),
  ]);
  const event = unnamed ? withoutNames(input, UNNAMED) : restricted ? withoutNames(input, UNNAMED_RESTRICTED) : input;
  return createEventsRepository(executor).appendEventWithAudit(event);
}
