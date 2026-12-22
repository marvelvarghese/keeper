// keeper-blocks KB-7: sending due reminders (design 2.7).
//
// The workspace's scheduler (scheduler.ts) calls `sendDueReminders` on its
// alarm. For each scheduled reminder that is due: the page must still be
// live and its person able to open it (else the reminder is cancelled); an
// inbox item and a `page.reminder` email are written, each keyed by the
// reminder so a retry never doubles them; then it is marked sent. A failed
// email leaves it scheduled for the next alarm, `failed` after five tries.
// The scheduler keeps no state of its own: everything is in kp_reminders.

import { buildIdempotencyKey, enqueueNotification } from "@saas/notifications-client";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository, createRemindersRepository, type StoredReminder } from "@saas/db/pages";
import { atLeast, resolveAccess } from "./access.js";
import type { Meter } from "./automations/meter.js";
import type { Env } from "./env.js";
import { INTERNAL_CALLER, blockLink, emailSnippet, lookupUsers, workspaceSlugAs } from "./inbox-email.js";

/** At most this many reminders are sent per alarm; the next alarm takes the rest at once. */
export const REMINDERS_PER_ALARM = 25;

export interface SendSummary {
  sent: number;
  cancelled: number;
  retried: number;
  /** When the next scheduled reminder is due, or null. */
  next: string | null;
}

/** The inbox item's id for a reminder: one per reminder, so a retry writes none twice. */
export function reminderInboxId(reminderId: string): string {
  const hex = reminderId.replace(/^rem_/, "");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

async function blockText(executor: SqlExecutor, r: StoredReminder): Promise<string> {
  try {
    const res = await executor.execute<{ text: string }>(`SELECT text FROM kp_blocks WHERE page_id = $1 AND org_id = $2 AND id = $3`, [r.pageId, r.orgId, r.blockId]);
    return String(res.rows[0]?.text ?? "");
  } catch {
    return "";
  }
}

export async function sendDueReminders(env: Env, orgId: Uuid, now: Date = new Date(), meter?: Meter): Promise<SendSummary> {
  const summary: SendSummary = { sent: 0, cancelled: 0, retried: 0, next: null };
  if (!env.PLATFORM_DB) return summary;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const reminders = createRemindersRepository(executor);
    const pages = createPagesRepository(executor);
    const due = await reminders.due(orgId, now, REMINDERS_PER_ALARM);
    const requestId = `reminders-${now.toISOString()}`;
    if (due.ok && due.value.length > 0) {
      const people = await lookupUsers(env, [...new Set(due.value.map((r) => r.userId))], requestId);
      for (const r of due.value) {
        // The rest are still due: the next alarm sends them.
        if (meter?.spent()) break;
        const page = await pages.getPage(orgId, r.pageId);
        const actor = { subjectId: r.userId, subjectType: "user" };
        const canRead =
          page.ok && !page.value.trashedAt && env.MEMBERSHIP_WORKER && env.POLICY_WORKER
            ? await resolveAccess({ db: env.PLATFORM_DB, membership: env.MEMBERSHIP_WORKER, policy: env.POLICY_WORKER }, actor, orgId, [r.pageId], requestId)
                .then((levels) => atLeast(levels.get(r.pageId) ?? "none", "view"))
                .catch(() => null)
            : false;
        if (canRead === null) {
          // KT-2 review: nobody could say, so it is tried again rather than cancelled for good.
          await reminders.markAttempt(orgId, r.id, now);
          summary.retried += 1;
          continue;
        }
        if (!canRead) {
          await reminders.markCancelled(orgId, r.id, now);
          summary.cancelled += 1;
          continue;
        }
        const title = page.ok ? page.value.title || "Untitled" : "Untitled";
        const snippet = emailSnippet(await blockText(executor, r));
        // The inbox item, once per reminder.
        await executor.execute(
          `INSERT OR IGNORE INTO kp_inbox_items (id, org_id, user_id, kind, page_id, block_id, actor, actor_type, created_at)
           VALUES ($1, $2, $3, 'reminder', $4, $5, $3, 'user', $6)`,
          [reminderInboxId(r.id), orgId, r.userId, r.pageId, r.blockId, now.toISOString()],
        );
        // The email, once per reminder (idempotency key), when notifications are wired.
        let emailed = true;
        const recipient = people.get(r.userId);
        if (env.NOTIFICATIONS_WORKER && recipient?.email) {
          try {
            const slug = await workspaceSlugAs(env, orgId, actor, requestId);
            const result = await enqueueNotification(
              env,
              { internalActor: INTERNAL_CALLER, actorSubjectType: "user", actorSubjectId: r.userId, requestId },
              {
                orgId,
                category: "product",
                templateKey: "page.reminder",
                templateData: { pageTitle: title, snippet, link: blockLink(env.APP_ORIGIN, slug, r.pageId, r.blockId, false) },
                recipient: { channel: "email", address: recipient.email },
                idempotencyKey: buildIdempotencyKey("page.reminder", r.id),
              },
            );
            emailed = result.ok;
          } catch {
            emailed = false;
          }
        }
        if (emailed) {
          const marked = await reminders.markSent(orgId, r.id, now);
          if (marked.ok && marked.value) summary.sent += 1;
        } else {
          await reminders.markAttempt(orgId, r.id, now);
          summary.retried += 1;
        }
      }
    }
    const next = await reminders.nextDue(orgId);
    summary.next = next.ok ? next.value : null;
    return summary;
  } finally {
    await executor.dispose();
  }
}
