import type { CreatePageRequest, CreatePageResponse, PublicPage } from "@saas/contracts/pages";
import type { ActorContext } from "./authz.js";

// pages-worker over the PAGES_WORKER service binding. Its internal paths are
// the public ones; it trusts the actor headers, so they are forwarded exactly
// as the edge set them. Every page decision (may this actor create a page
// here, open this page) is pages-worker's: meetings-worker never decides page
// access itself.

const PAGES_ORIGIN = "https://pages.internal";

function actorHeaders(actor: ActorContext, requestId: string, json: boolean): Headers {
  const headers = new Headers();
  headers.set("x-request-id", requestId);
  headers.set("x-actor-subject-id", actor.subjectId);
  headers.set("x-actor-subject-type", actor.subjectType);
  if (actor.email) headers.set("x-actor-email", actor.email);
  if (json) headers.set("content-type", "application/json");
  return headers;
}

function pagesUrl(orgPublicId: string, rest: string): string {
  return `${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/pages${rest}`;
}

export type CreatePageResult =
  | { ok: true; page: PublicPage }
  /** pages-worker refused (4xx): its answer is passed on to the caller as-is. */
  | { ok: false; refused: Response }
  /** pages-worker failed or could not be reached. */
  | { ok: false; refused: null };

export async function createPage(
  pages: Fetcher,
  orgPublicId: string,
  actor: ActorContext,
  requestId: string,
  body: CreatePageRequest,
): Promise<CreatePageResult> {
  let response: Response;
  try {
    response = await pages.fetch(pagesUrl(orgPublicId, ""), {
      method: "POST",
      headers: actorHeaders(actor, requestId, true),
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, refused: null };
  }

  if (response.status >= 400 && response.status < 500) {
    const text = await response.text().catch(() => "");
    return {
      ok: false,
      refused: new Response(text, {
        status: response.status,
        headers: { "content-type": "application/json" },
      }),
    };
  }
  if (response.status !== 201 && response.status !== 200) return { ok: false, refused: null };

  try {
    const parsed = (await response.json()) as { data?: CreatePageResponse };
    const page = parsed.data?.page;
    if (!page || typeof page.id !== "string") return { ok: false, refused: null };
    return { ok: true, page };
  } catch {
    return { ok: false, refused: null };
  }
}

/** True only when pages-worker answers 200 to the actor reading the page. */
export async function canReadPage(
  pages: Fetcher,
  orgPublicId: string,
  pagePublicId: string,
  actor: ActorContext,
  requestId: string,
): Promise<boolean> {
  try {
    const response = await pages.fetch(pagesUrl(orgPublicId, `/${encodeURIComponent(pagePublicId)}`), {
      method: "GET",
      headers: actorHeaders(actor, requestId, false),
    });
    // The body is not needed; drain it so the binding's stream is released.
    await response.body?.cancel().catch(() => undefined);
    return response.status === 200;
  } catch {
    return false;
  }
}

/**
 * Move a page to the trash (`DELETE …/pages/{id}`), as the actor. Used to
 * undo a page whose meeting row could not be written. Best effort: true when
 * pages-worker answered 2xx.
 */
export async function trashPage(
  pages: Fetcher,
  orgPublicId: string,
  pagePublicId: string,
  actor: ActorContext,
  requestId: string,
): Promise<boolean> {
  try {
    const response = await pages.fetch(pagesUrl(orgPublicId, `/${encodeURIComponent(pagePublicId)}`), {
      method: "DELETE",
      headers: actorHeaders(actor, requestId, false),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.status >= 200 && response.status < 300;
  } catch {
    return false;
  }
}
