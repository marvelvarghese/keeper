// KC-2 (keeper-collab design §1, "Writes that did not come through the
// room"): after a merge that did not come from the page's live room — an
// HTTP-fallback tab, an agent, Enhance, a restore — the change is posted to
// sync-worker's internal apply route, fire and forget. The room, if anyone
// is in it, applies it and relays it; if nobody is, it ignores it and the
// next load reads the stored document.
//
// The room's own flushes carry `x-keeper-origin: room` and are not sent back.
// The header only ever suppresses a broadcast, never grants anything, and
// api-edge does not forward it (its forwarded headers are an allow-list).

import { bytesToBase64 } from "./base64.js";
import type { RouteContext } from "./handlers/shared.js";

export const ROOM_ORIGIN_HEADER = "x-keeper-origin";
const SYNC_ORIGIN = "https://sync.internal";
const PAGE_PATH_RE = /^\/v1\/organizations\/([^/]+)\/pages\/([^/]+)(?:\/|$)/;

/** Who made a write, as the room shows it. */
export interface RoomWriter {
  type: "user" | "agent";
  /** `usr_…` or `agc_…`. */
  id: string;
  /** The agent connection's name; empty for a person (the app knows its members' names). */
  name: string;
}

function writerOf(ctx: RouteContext): RoomWriter {
  const agent = ctx.actor.agent;
  if (agent) return { type: "agent", id: agent.connectionId, name: agent.name };
  return { type: "user", id: ctx.actor.subjectId, name: "" };
}

/**
 * The `onApplied` hook for a doc route's merge: posts the change to the
 * page's room. Undefined when the write came from the room, or there is no
 * sync-worker bound.
 */
export function roomBroadcast(ctx: RouteContext): ((change: Uint8Array) => void) | undefined {
  const sync = ctx.env.SYNC_WORKER;
  if (!sync) return undefined;
  if (ctx.request.headers.get(ROOM_ORIGIN_HEADER) === "room") return undefined;
  const match = new URL(ctx.request.url).pathname.match(PAGE_PATH_RE);
  if (!match) return undefined;
  const [, org, page] = match;
  const writer = writerOf(ctx);

  return (change) => {
    if (change.byteLength === 0) return;
    const sent = sync
      .fetch(`${SYNC_ORIGIN}/internal/rooms/${org}/${page}/apply`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-id": ctx.requestId },
        body: JSON.stringify({ update: bytesToBase64(change), writer }),
      })
      .then((response) => response.body?.cancel())
      .catch(() => undefined);
    if (ctx.execution) ctx.execution.waitUntil(sent);
  };
}

/**
 * KS-5: tells the page's room that who may open it changed (a grant, a
 * restriction), so it asks again for everyone there and closes the sockets of
 * people who lost access. Fire and forget; the room also re-checks every five
 * minutes. `orgPublic` and `pagePublic` are public ids.
 */
export function roomRecheck(ctx: Pick<RouteContext, "env" | "requestId" | "execution">, orgPublic: string, pagePublic: string): void {
  const sync = ctx.env.SYNC_WORKER;
  if (!sync) return;
  const sent = sync
    .fetch(`${SYNC_ORIGIN}/internal/rooms/${orgPublic}/${pagePublic}/recheck`, {
      method: "POST",
      headers: { "x-request-id": ctx.requestId },
    })
    .then((response) => response.body?.cancel())
    .catch(() => undefined);
  if (ctx.execution) ctx.execution.waitUntil(sent);
}

/**
 * KE-7: has the page's room save what is being typed, and waits for it. False
 * when it could not, so that a page is not copied without its last words.
 */
export async function roomSave(ctx: Pick<RouteContext, "env" | "requestId">, orgPublic: string, pagePublic: string): Promise<boolean> {
  const sync = ctx.env.SYNC_WORKER;
  if (!sync) return true;
  try {
    const response = await sync.fetch(`${SYNC_ORIGIN}/internal/rooms/${orgPublic}/${pagePublic}/save`, { method: "POST", headers: { "x-request-id": ctx.requestId } });
    return response.ok && ((await response.json()) as { saved?: boolean }).saved === true;
  } catch {
    return false;
  }
}
