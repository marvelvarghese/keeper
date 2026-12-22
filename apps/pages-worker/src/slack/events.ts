import type { KeeperEventType } from "@saas/contracts/keeper-events";
import type { SqlExecutor } from "@saas/db/d1";
import type { SlackDestination } from "@saas/db/databases";
import { createEventsRepository } from "@saas/db/events";
import { orgPublicId } from "../ids.js";

/** A Slack channel was added, changed, removed or turned off: for the audit log and webhooks. Never fails the change it reports. */
export async function appendSlackEvent(
  executor: SqlExecutor,
  type: Extract<KeeperEventType, `slack.${string}`>,
  d: Pick<SlackDestination, "id" | "orgId" | "name">,
  by: { actorType: string; actorId: string; requestId: string },
  description: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  try {
    await createEventsRepository(executor).appendEventWithAudit({
      event: {
        id: crypto.randomUUID(),
        type,
        version: 1,
        source: "pages-worker",
        occurredAt: new Date(),
        actorType: by.actorType,
        actorId: by.actorId,
        orgId: d.orgId,
        subjectKind: "slack_destination",
        subjectId: d.id,
        subjectName: d.name,
        requestId: by.requestId,
        payload: { orgId: orgPublicId(d.orgId), destinationId: d.id, name: d.name, ...payload },
      },
      audit: { id: crypto.randomUUID(), category: "integrations", description },
    });
  } catch {
    // The change is made; only its record is missing.
  }
}
