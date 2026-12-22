// pages-worker over the PAGES_WORKER service binding. Its internal paths are
// the public ones and it trusts the x-actor-* headers, so every call is made
// as the person it is for: the room never decides page access itself. A load
// is made as the person whose socket woke the room; a flush as the person who
// typed the edits it carries (keeper-collab design §1).

const PAGES_ORIGIN = "https://pages.internal";

/** Sent on every flush, so pages-worker does not broadcast the room's own writes back to it (KC-2). */
export const ROOM_ORIGIN_HEADER = "x-keeper-origin";
export const ROOM_ORIGIN = "room";

/** Who a load or a flush is made as. Stored per person, so a flush works after every socket closed. */
export interface RoomActor {
  userId: string;
  email: string | null;
  /** The editor schema version the person's app declared (KB-1); 1 when it declared none. */
  schemaVersion: number;
}

function headers(actor: RoomActor, json: boolean): Headers {
  const h = new Headers();
  h.set("x-request-id", crypto.randomUUID());
  h.set("x-actor-subject-id", actor.userId);
  h.set("x-actor-subject-type", "user");
  if (actor.email) h.set("x-actor-email", actor.email);
  if (json) h.set("content-type", "application/json");
  return h;
}

function docUrl(orgPublicId: string, pagePublicId: string): string {
  return `${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/pages/${encodeURIComponent(pagePublicId)}/doc`;
}

export type LoadResult =
  | { ok: true; state: string }
  /** The person cannot open the page (or it is gone). */
  | { ok: false; forbidden: true }
  | { ok: false; forbidden: false };

export async function loadDoc(pages: Fetcher, org: string, page: string, actor: RoomActor): Promise<LoadResult> {
  let response: Response;
  try {
    response = await pages.fetch(docUrl(org, page), { method: "GET", headers: headers(actor, false) });
  } catch {
    return { ok: false, forbidden: false };
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, forbidden: true };
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, forbidden: false };
  }
  try {
    const parsed = (await response.json()) as { data?: { state?: unknown } };
    const state = parsed.data?.state;
    if (typeof state !== "string") return { ok: false, forbidden: false };
    return { ok: true, state };
  } catch {
    return { ok: false, forbidden: false };
  }
}

export type AccessResult =
  | { kind: "ok"; write: boolean }
  /** 404: the person cannot read the page, or it is not there. */
  | { kind: "forbidden" }
  | { kind: "unavailable" };

/** KC-2: what the person may do with the page (pages-worker's GET …/access), for their ticket. */
export async function pageAccess(
  pages: Fetcher,
  org: string,
  page: string,
  actor: RoomActor,
  requestId: string,
): Promise<AccessResult> {
  const url = docUrl(org, page).replace(/\/doc$/, "/access");
  const h = headers(actor, false);
  h.set("x-request-id", requestId);
  let response: Response;
  try {
    response = await pages.fetch(url, { method: "GET", headers: h });
  } catch {
    return { kind: "unavailable" };
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: "forbidden" };
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: "unavailable" };
  }
  try {
    const parsed = (await response.json()) as { data?: { read?: unknown; write?: unknown } };
    if (parsed.data?.read !== true) return { kind: "forbidden" };
    return { kind: "ok", write: parsed.data.write === true };
  } catch {
    return { kind: "unavailable" };
  }
}

export type FlushOutcome =
  /** Merged. `update` is what the room lacks, when it sent its state vector. */
  | { kind: "saved"; update: string | null }
  /** 404: the person lost access, or the page is gone. Drop their edits. */
  | { kind: "forbidden" }
  /** 409 schema_too_new: the page was written by a newer editor. Drop their edits. */
  | { kind: "schema_too_new" }
  /** Any other 4xx but 409 conflict and 429: the edits can never be saved. Drop them. */
  | { kind: "refused"; status: number }
  /** 5xx, 429, 409 conflict or the binding failed: try again later. */
  | { kind: "retry" };

export async function mergeDoc(
  pages: Fetcher,
  org: string,
  page: string,
  actor: RoomActor,
  update: string,
  stateVector: string | null,
): Promise<FlushOutcome> {
  const h = headers(actor, true);
  h.set(ROOM_ORIGIN_HEADER, ROOM_ORIGIN);
  const body: Record<string, unknown> = { update, schemaVersion: actor.schemaVersion };
  if (stateVector) body.stateVector = stateVector;
  let response: Response;
  try {
    response = await pages.fetch(docUrl(org, page), { method: "POST", headers: h, body: JSON.stringify(body) });
  } catch {
    return { kind: "retry" };
  }
  const status = response.status;
  type Answer = { data?: { update?: unknown }; error?: { code?: unknown } };
  let parsed: Answer | null = null;
  try {
    parsed = (await response.json()) as Answer;
  } catch {
    parsed = null;
  }
  if (status === 200 || status === 201) {
    const next = parsed?.data?.update;
    return { kind: "saved", update: typeof next === "string" && next.length > 0 ? next : null };
  }
  if (status === 404) return { kind: "forbidden" };
  if (status === 409) {
    return parsed?.error?.code === "schema_too_new" ? { kind: "schema_too_new" } : { kind: "retry" };
  }
  if (status === 429 || status >= 500) return { kind: "retry" };
  return { kind: "refused", status };
}
