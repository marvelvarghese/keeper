// KT-2 review: events about a page of a closed or private teamspace carry no
// title, file name, property name or other words of the page. Workspace owners
// and admins read the audit log and webhooks send it on, and neither need be
// in the teamspace. Every event pages-worker writes about a page goes through
// here; ids stay, so its people can still find what an entry is about.

import type { SqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";

type EventInput = Parameters<ReturnType<typeof createEventsRepository>["appendEventWithAudit"]>[0];

/** The section an event's page is in, or the page to look it up by. */
export type EventPlace = { teamspaceId: string | null } | { pageId: string };

export const UNNAMED = "In a teamspace";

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
function withoutNames(input: EventInput): EventInput {
  const payload: Record<string, unknown> = { ...input.event.payload };
  delete payload.title;
  delete payload.name;
  return {
    ...input,
    event: { ...input.event, subjectName: UNNAMED, payload },
    audit: { ...input.audit, description: `${UNNAMED}: ${input.event.type.replaceAll(".", " ").replaceAll("_", " ")}` },
  };
}

/** Appends an event about a page (or its file, comment or export), named only where everyone in the workspace may know the name. */
export async function appendEventAboutPage(executor: SqlExecutor, place: EventPlace, input: EventInput) {
  const unnamed = await isUnnamed(executor, input.event.orgId, place);
  return createEventsRepository(executor).appendEventWithAudit(unnamed ? withoutNames(input) : input);
}
