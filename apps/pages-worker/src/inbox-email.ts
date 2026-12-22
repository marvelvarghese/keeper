// Email for inbox items (keeper-collab KC-10, design §7).
//
// After a batch wrote inbox items, each item enqueues one email through
// notifications-worker: `page.mentioned` for a mention in a page,
// `comment.created` for a mention in a comment or a reply. The idempotency key
// is the item's id, so a retry never sends twice. It all runs after the write
// answered (`ctx.waitUntil`): a failed lookup or send never fails the write.
// Recipients' notification preferences are notifications-worker's to honour.

import type { InternalUsersLookupResponse } from "@saas/contracts/auth";
import type { GetOrganizationResponse } from "@saas/contracts/membership";
import { buildIdempotencyKey, enqueueNotification } from "@saas/notifications-client";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository } from "@saas/db/pages";
import type { Env } from "./env.js";
import { effectiveActorId } from "./agent-scope.js";
import type { RouteContext } from "./handlers/shared.js";
import { orgPublicId, pagePublicId } from "./ids.js";

export const INTERNAL_CALLER = "pages-worker";
const IDENTITY_LOOKUP_URL = "https://identity.internal/v1/internal/identity/users/lookup";

export interface EmailItem {
  /** The inbox item's raw UUID: the idempotency key. */
  id: string;
  userId: string;
  kind: "mention" | "comment" | "reply";
  blockId: string;
  /** The block's text or the comment's words. */
  snippet: string;
}

export interface EmailContext {
  pageId: Uuid;
  /** Read from the page when not given. */
  pageTitle?: string;
}

/** At most 140 characters, mention tokens shown as "@". */
export function emailSnippet(text: string): string {
  const plain = text.replace(/@\[(?:usr|pg)_[0-9a-f]{32}\]/g, "@").replace(/\s+/g, " ").trim();
  return plain.length > 140 ? `${plain.slice(0, 139)}…` : plain;
}

export async function lookupUsers(env: Env, ids: string[], requestId: string): Promise<Map<string, { email: string; name: string }>> {
  // No names, no emails: nothing is sent.
  return (await readUsers(env, ids, requestId)) ?? new Map<string, { email: string; name: string }>();
}

/** The same, or null when identity could not say (not the same as knowing nobody). */
export async function readUsers(env: Env, ids: string[], requestId: string): Promise<Map<string, { email: string; name: string }> | null> {
  const out = new Map<string, { email: string; name: string }>();
  if (!env.IDENTITY_WORKER || ids.length === 0) return out;
  try {
    const response = await env.IDENTITY_WORKER.fetch(IDENTITY_LOOKUP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-caller": INTERNAL_CALLER, "x-request-id": requestId },
      body: JSON.stringify({ userIds: ids.slice(0, 100) }),
    });
    if (!response.ok) return null;
    const parsed = (await response.json()) as { data?: InternalUsersLookupResponse };
    for (const user of parsed.data?.users ?? []) {
      out.set(user.id, { email: user.email, name: user.displayName?.trim() || user.email });
    }
  } catch {
    return null;
  }
  return out;
}

/** The workspace's slug, read as the actor (a member), for the link. */
async function workspaceSlug(ctx: RouteContext): Promise<string | null> {
  return workspaceSlugAs(ctx.env, ctx.orgId, ctx.actor, ctx.requestId);
}

/** The workspace's slug, read as `actor` (a member), or null. */
export async function workspaceSlugAs(
  env: Env,
  orgId: Uuid,
  actor: { subjectId: string; subjectType: string },
  requestId: string,
): Promise<string | null> {
  const ctx = { env, orgId, actor, requestId };
  const membership = ctx.env.MEMBERSHIP_WORKER;
  if (!membership) return null;
  try {
    const response = await membership.fetch(`https://membership.internal/v1/organizations/${orgPublicId(ctx.orgId)}`, {
      method: "GET",
      headers: {
        "x-request-id": ctx.requestId,
        "x-actor-subject-id": ctx.actor.subjectId,
        "x-actor-subject-type": ctx.actor.subjectType,
      },
    });
    if (!response.ok) return null;
    const parsed = (await response.json()) as { data?: GetOrganizationResponse };
    return parsed.data?.organization.slug ?? null;
  } catch {
    return null;
  }
}

/** `<APP_ORIGIN>/w/<slug>/p/<page>#block-<id>` (or `#thread-` for a comment), or "" without an origin. */
export function blockLink(appOrigin: string | undefined, slug: string | null, pageId: Uuid, blockId: string, thread: boolean): string {
  if (!appOrigin || !slug) return "";
  const base = appOrigin.replace(/\/+$/, "");
  return `${base}/w/${encodeURIComponent(slug)}/p/${pagePublicId(pageId)}#${thread ? "thread" : "block"}-${encodeURIComponent(blockId)}`;
}

/** Sends the emails for `items`, after the answer. */
export function emailInboxItems(ctx: RouteContext, items: EmailItem[], about: EmailContext): void {
  // Mentions written by the merge, named as the merge's callback hands them.
  if (items.length === 0 || !ctx.env.NOTIFICATIONS_WORKER) return;
  const run = (async () => {
    const actorId = effectiveActorId(ctx.actor);
    const people = await lookupUsers(
      ctx.env,
      [...new Set([...items.map((i) => i.userId), ...(ctx.actor.agent ? [] : [ctx.actor.subjectId])])],
      ctx.requestId,
    );
    const actorName = ctx.actor.agent ? ctx.actor.agent.name : (people.get(actorId)?.name ?? "Someone");
    const slug = await workspaceSlug(ctx);
    let pageTitle = about.pageTitle;
    if (pageTitle === undefined && ctx.env.PLATFORM_DB) {
      const page = await createPagesRepository(createSqlExecutor(ctx.env.PLATFORM_DB)).getPage(ctx.orgId, about.pageId);
      pageTitle = page.ok ? page.value.title : "";
    }
    await Promise.all(
      items.map(async (item) => {
        const recipient = people.get(item.userId);
        if (!recipient?.email) return;
        const templateKey = item.kind === "mention" ? "page.mentioned" : "comment.created";
        await enqueueNotification(
          ctx.env,
          { internalActor: INTERNAL_CALLER, actorSubjectType: ctx.actor.subjectType, actorSubjectId: ctx.actor.subjectId, requestId: ctx.requestId },
          {
            orgId: ctx.orgId,
            category: "product",
            templateKey,
            templateData: {
              actorName,
              pageTitle: pageTitle || "Untitled",
              snippet: emailSnippet(item.snippet),
              kind: item.kind,
              link: blockLink(ctx.env.APP_ORIGIN, slug, about.pageId, item.blockId, item.kind !== "mention"),
            },
            recipient: { channel: "email", address: recipient.email },
            idempotencyKey: buildIdempotencyKey(templateKey, item.id),
          },
        ).catch(() => undefined);
      }),
    );
  })().catch(() => undefined);
  if (ctx.execution) ctx.execution.waitUntil(run);
}
