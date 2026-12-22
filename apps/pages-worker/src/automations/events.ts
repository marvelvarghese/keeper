import type { KeeperEventType } from "@saas/contracts/keeper-events";
import type { SqlExecutor } from "@saas/db/d1";
import type { Automation } from "@saas/db/databases";
import { isHiddenFromWorkspace } from "../handlers/shared.js";
import { orgPublicId, pagePublicId } from "../ids.js";
import { appendEventAboutPage } from "../unnamed-events.js";

export type AutomationChangeEvent = Exclude<Extract<KeeperEventType, `automation.${string}`>, "automation.fired">;

/** An automation was made, changed, deleted or turned off: for the audit log and webhooks. Never fails the change it reports. */
export async function appendAutomationEvent(
  executor: SqlExecutor,
  type: AutomationChangeEvent,
  automation: Pick<Automation, "id" | "orgId" | "databaseId" | "name">,
  by: { actorType: string; actorId: string; requestId: string },
  description: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  try {
    const hidden = await isHiddenFromWorkspace(executor, automation.orgId, automation.databaseId);
    await appendEventAboutPage(executor, { pageId: automation.databaseId }, {
      event: {
        id: crypto.randomUUID(),
        type,
        version: 1,
        source: "pages-worker",
        occurredAt: new Date(),
        actorType: by.actorType,
        actorId: by.actorId,
        orgId: automation.orgId,
        subjectKind: "page",
        subjectId: automation.databaseId,
        subjectName: automation.name,
        requestId: by.requestId,
        payload: {
          orgId: orgPublicId(automation.orgId),
          automationId: automation.id,
          databaseId: pagePublicId(automation.databaseId),
          name: hidden ? null : automation.name,
          ...payload,
        },
      },
      audit: { id: crypto.randomUUID(), category: "pages", description },
    });
  } catch {
    // The change is made; only its record is missing.
  }
}
