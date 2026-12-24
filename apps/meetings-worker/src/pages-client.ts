import type { MarkdownBlock } from "@saas/blocks/markdown";
import { INTERNAL_FILES_DELETE_PATH } from "@saas/contracts/pages";
import type {
  DeleteFilesRequest,
  DeleteFilesResponse,
  PublicFile,
  UploadFileResponse,
  AppendBlocksRequest,
  AppendBlocksResponse,
  CreatePageRequest,
  CreatePageResponse,
  GetFileResponse,
  GetPageAccessResponse,
  GetPageContentResponse,
  ListTeamspacesResponse,
  PublicPage,
  ReadableDatabasesResponse,
  ReadablePageContentsResponse,
  ReadablePagesResponse,
  RestorePageVersionResponse,
  RowChangesRequest,
  RowChangesResponse,
  SearchPagesResponse,
  UpdatePageRequest,
} from "@saas/contracts/pages";
import type { MyTask, MyTasksResponse, PublicDatabase, QueryDatabaseRequest, QueryDatabaseResponse } from "@saas/contracts/databases";
import type { AboutMeTextResponse, BriefSourcesRequest, BriefSourcesResponse, FillKnowledgeRequest, FillKnowledgeResponse, FillTasksRequest, FillTasksResponse, KnowledgeResponse, TodosRequest, TodosResponse } from "@saas/contracts/knowledge";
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
  // KG-9: an agent's page calls carry its connection, so pages-worker applies
  // the connection's access and root-page confinement, and attributes writes
  // to it.
  if (actor.agent) headers.set("x-agent-connection-id", actor.agent.connectionId);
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
 * KT-2 review: may the actor edit the page? What writes to a meeting asks
 * this: everyone in the workspace can open a page of an open teamspace, and
 * only its people can change it. Null when pages-worker could not say. The
 * level is asked, not `write`, which is false in the trash: a recording can
 * still be stopped there.
 */
export async function canEditPage(
  pages: Fetcher,
  orgPublicId: string,
  pagePublicId: string,
  actor: ActorContext,
  requestId: string,
): Promise<boolean | null> {
  try {
    const response = await pages.fetch(pagesUrl(orgPublicId, `/${encodeURIComponent(pagePublicId)}/access`), {
      method: "GET",
      headers: actorHeaders(actor, requestId, false),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return response.status === 404 ? false : null;
    }
    const level = ((await response.json()) as { data?: { level?: unknown } }).data?.level;
    return level === "edit" || level === "full";
  } catch {
    return null;
  }
}

/** KX-5: the actor's access to a page, and who else has it. 404 when they cannot open it. */
export function pageAccess(pages: Fetcher, orgPublicId: string, pagePublicId: string, actor: ActorContext, requestId: string) {
  return getOrPost<GetPageAccessResponse>(pages, orgPublicId, `pages/${encodeURIComponent(pagePublicId)}/access`, actor, requestId);
}

/** KX-5: the teamspaces the actor knows of, with their level in each. */
export function listTeamspaces(pages: Fetcher, orgPublicId: string, actor: ActorContext, requestId: string) {
  return getOrPost<ListTeamspacesResponse>(pages, orgPublicId, "teamspaces", actor, requestId);
}

/** KX-5: move a page, as the actor. False when pages-worker refused or failed. */
export async function movePage(pages: Fetcher, orgPublicId: string, pagePublicId: string, to: Pick<UpdatePageRequest, "parentId" | "teamspaceId">, actor: ActorContext, requestId: string): Promise<boolean> {
  try {
    const response = await pages.fetch(pagesUrl(orgPublicId, `/${encodeURIComponent(pagePublicId)}`), { method: "PATCH", headers: actorHeaders(actor, requestId, true), body: JSON.stringify(to) });
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  }
}

/** KX-4: may the actor change who has access to the page (full access)? Null when pages-worker could not say. */
export async function canSharePage(pages: Fetcher, orgPublicId: string, pagePublicId: string, actor: ActorContext, requestId: string): Promise<boolean | null> {
  const asked = await pageAccess(pages, orgPublicId, pagePublicId, actor, requestId);
  return asked.ok ? asked.value.canShare === true : asked.status === 404 ? false : null;
}

/**
 * KT-2: the items whose page the actor may read, in their order. Null when
 * pages-worker could not say, so a list fails rather than show a meeting in a
 * page the actor cannot open.
 */
export async function filterReadable<T extends { pageId: string }>(
  pages: Fetcher,
  orgPublicId: string,
  items: readonly T[],
  toPublic: (pageId: string) => string,
  actor: ActorContext,
  requestId: string,
): Promise<T[] | null> {
  const readable = await readablePageIds(pages, orgPublicId, [...new Set(items.map((item) => toPublic(item.pageId)))], actor, requestId);
  return readable && items.filter((item) => readable.has(toPublic(item.pageId)));
}

// ── Enhance (KG-4) ───────────────────────────────────────────

/**
 * Sent on Enhance's writes. pages-worker records it on the version the write
 * makes (`kp_page_versions.via`), so the page's history shows Enhance and the
 * version before it can be restored. Attribution, not authority: the write is
 * still checked as the actor's.
 *
 * KG-9: when an agent runs Enhance the write also carries the agent's
 * `x-agent-connection-id`, and pages-worker records the agent instead (actor
 * `agc_…`, type `agent`, no `via`): the more specific attribution wins, as it
 * does for every MCP write.
 */
export const INTERNAL_CALLER = "meetings-worker";

export type PagesCallResult<T> =
  | { ok: true; value: T }
  /** pages-worker answered this status (4xx or 5xx), or null when it could not be reached. */
  | { ok: false; status: number | null; code: string | null };

async function readEnvelope<T>(response: Response): Promise<PagesCallResult<T>> {
  if (!response.ok) {
    let code: string | null = null;
    try {
      const body = (await response.json()) as { error?: { code?: unknown } };
      code = typeof body.error?.code === "string" ? body.error.code : null;
    } catch {
      code = null;
    }
    return { ok: false, status: response.status, code };
  }
  try {
    const parsed = (await response.json()) as { data?: T };
    if (parsed.data === undefined) return { ok: false, status: response.status, code: null };
    return { ok: true, value: parsed.data };
  } catch {
    return { ok: false, status: response.status, code: null };
  }
}

/** The page's document as blocks (`GET …/pages/{id}/content`), read as the actor. */
export async function getPageContent(
  pages: Fetcher,
  orgPublicId: string,
  pagePublicId: string,
  actor: ActorContext,
  requestId: string,
): Promise<PagesCallResult<{ blocks: MarkdownBlock[]; seq: number }>> {
  try {
    const response = await pages.fetch(pagesUrl(orgPublicId, `/${encodeURIComponent(pagePublicId)}/content`), {
      method: "GET",
      headers: actorHeaders(actor, requestId, false),
    });
    const result = await readEnvelope<GetPageContentResponse>(response);
    if (!result.ok) return result;
    const blocks = Array.isArray(result.value.blocks) ? (result.value.blocks as MarkdownBlock[]) : [];
    return { ok: true, value: { blocks, seq: result.value.seq } };
  } catch {
    return { ok: false, status: null, code: null };
  }
}

/**
 * KV-5: an uploaded file's bytes, read as the actor: pages-worker checks they
 * may open the file's page and signs its address; the bytes are then read over
 * the same binding. Null when it is not theirs, not one of `types`, larger
 * than `maxBytes`, or cannot be read.
 */
export async function getFileBytes(
  pages: Fetcher,
  orgPublicId: string,
  fileId: string,
  actor: ActorContext,
  requestId: string,
  limit: { types: ReadonlySet<string>; maxBytes: number },
): Promise<Uint8Array | null> {
  try {
    const found = await readEnvelope<GetFileResponse>(
      await pages.fetch(`${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/files/${encodeURIComponent(fileId)}`, {
        method: "GET",
        headers: actorHeaders(actor, requestId, false),
      }),
    );
    if (!found.ok) return null;
    const { file, downloadUrl } = found.value;
    if (!limit.types.has(file.mime) || file.size > limit.maxBytes) return null;
    const signed = new URL(downloadUrl);
    const response = await pages.fetch(`${PAGES_ORIGIN}${signed.pathname}${signed.search}`, { headers: { "x-request-id": requestId } });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength > 0 && bytes.byteLength <= limit.maxBytes ? bytes : null;
  } catch {
    return null;
  }
}

/** KY-1: add a file to the page, as the actor (`POST …/pages/{id}/files`). */
export async function uploadFile(
  pages: Fetcher,
  orgPublicId: string,
  pagePublicId: string,
  actor: ActorContext,
  requestId: string,
  file: { id: string; bytes: Uint8Array; mime: string; name: string },
): Promise<PagesCallResult<PublicFile>> {
  try {
    const headers = actorHeaders(actor, requestId, false);
    headers.set("content-type", file.mime);
    headers.set("content-length", String(file.bytes.byteLength));
    headers.set("x-file-name", encodeURIComponent(file.name));
    // Known before it is made, so that it can be deleted whatever becomes of the answer.
    headers.set("x-file-id", file.id);
    headers.set("x-internal-caller", INTERNAL_CALLER);
    const result = await readEnvelope<UploadFileResponse>(await pages.fetch(pagesUrl(orgPublicId, `/${encodeURIComponent(pagePublicId)}/files`), { method: "POST", headers, body: new Uint8Array(file.bytes) }));
    return result.ok ? { ok: true, value: result.value.file } : result;
  } catch {
    return { ok: false, status: null, code: null };
  }
}

/**
 * KY-1: delete files this worker made, for good, whoever asked or nobody did
 * (retention). No member's access is checked: whoever may delete what was
 * recorded was checked here. They leave their page too (KY-2), as `by`: with
 * the files, so that what fails is asked for again whole. The edge has no such
 * route.
 */
export async function deleteFiles(pages: Fetcher, orgPublicId: string, fileIds: readonly string[], by: string, requestId: string): Promise<boolean> {
  try {
    const response = await pages.fetch(`${PAGES_ORIGIN}${INTERNAL_FILES_DELETE_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": requestId, "x-internal-caller": INTERNAL_CALLER },
      body: JSON.stringify({ orgId: orgPublicId, fileIds, by } satisfies DeleteFilesRequest),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return false;
    }
    // One from before KY-2, in the minutes of a deploy, leaves them on the page: asked again later.
    return ((await response.json()) as { data?: DeleteFilesResponse }).data?.outOfPage === true;
  } catch {
    return false;
  }
}

/**
 * Append blocks to the page (`POST …/pages/{id}/blocks`) as the actor,
 * through meetings-worker: with `replaceBlockIds`, they take the place of the
 * last run's blocks in the same write.
 */
export async function appendPageBlocks(
  pages: Fetcher,
  orgPublicId: string,
  pagePublicId: string,
  actor: ActorContext,
  requestId: string,
  body: AppendBlocksRequest,
): Promise<PagesCallResult<AppendBlocksResponse>> {
  try {
    const headers = actorHeaders(actor, requestId, true);
    headers.set("x-internal-caller", INTERNAL_CALLER);
    const response = await pages.fetch(pagesUrl(orgPublicId, `/${encodeURIComponent(pagePublicId)}/blocks`), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return await readEnvelope<AppendBlocksResponse>(response);
  } catch {
    return { ok: false, status: null, code: null };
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

// ── Ask your meetings (KG-17) ────────────────────────────────

async function readablePages<T>(
  pages: Fetcher,
  orgPublicId: string,
  actor: ActorContext,
  requestId: string,
  body: { pageIds: readonly string[]; content?: true; forWrite?: true },
): Promise<PagesCallResult<T>> {
  try {
    const response = await pages.fetch(`${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/readable-pages`, {
      method: "POST",
      headers: actorHeaders(actor, requestId, true),
      body: JSON.stringify(body),
    });
    return await readEnvelope<T>(response);
  } catch {
    return { ok: false, status: null, code: null };
  }
}

/** Which of these pages the actor can open; null when that could not be told. */
export async function readablePageIds(
  pages: Fetcher,
  orgPublicId: string,
  pageIds: readonly string[],
  actor: ActorContext,
  requestId: string,
): Promise<Set<string> | null> {
  if (pageIds.length === 0) return new Set();
  const result = await readablePages<ReadablePagesResponse>(pages, orgPublicId, actor, requestId, { pageIds });
  return result.ok && Array.isArray(result.value.pageIds) ? new Set(result.value.pageIds) : null;
}

// ── The chat's reads (keeper-chat KH-2) ──────────────────────

export type ReadablePage = ReadablePageContentsResponse["pages"][number];

/** One page as the actor may read it, title and version with it. Not found is `status: 404`. */
export async function readPage(
  pages: Fetcher,
  orgPublicId: string,
  pagePublicId: string,
  actor: ActorContext,
  requestId: string,
  /** KH-4: with whether they may edit it, and who else can open it. */
  forWrite = false,
): Promise<PagesCallResult<ReadablePage>> {
  const result = await readablePages<ReadablePageContentsResponse>(pages, orgPublicId, actor, requestId, { pageIds: [pagePublicId], content: true, ...(forWrite ? { forWrite } : {}) });
  if (!result.ok) return result;
  const page = result.value.pages[0];
  return page ? { ok: true, value: page } : { ok: false, status: result.value.failed > 0 ? 503 : 404, code: null };
}

async function getOrPost<T>(pages: Fetcher, orgPublicId: string, rest: string, actor: ActorContext, requestId: string, body?: unknown): Promise<PagesCallResult<T>> {
  try {
    const response = await pages.fetch(`${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/${rest}`, {
      method: body === undefined ? "GET" : "POST",
      headers: actorHeaders(actor, requestId, body !== undefined),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return await readEnvelope<T>(response);
  } catch {
    return { ok: false, status: null, code: null };
  }
}

export function searchPages(pages: Fetcher, orgPublicId: string, query: { q: string; teamspaceId?: string }, actor: ActorContext, requestId: string) {
  const params = new URLSearchParams({ q: query.q, any: "1", ...(query.teamspaceId ? { teamspace: query.teamspaceId } : {}) });
  return getOrPost<SearchPagesResponse>(pages, orgPublicId, `search?${params.toString()}`, actor, requestId);
}

export function readableDatabases(pages: Fetcher, orgPublicId: string, body: { query?: string; teamspaceId?: string }, actor: ActorContext, requestId: string) {
  return getOrPost<ReadableDatabasesResponse>(pages, orgPublicId, "readable-databases", actor, requestId, body);
}

export function getDatabase(pages: Fetcher, orgPublicId: string, databaseId: string, actor: ActorContext, requestId: string) {
  return getOrPost<{ database: PublicDatabase }>(pages, orgPublicId, `databases/${encodeURIComponent(databaseId)}`, actor, requestId);
}

export function queryDatabase(pages: Fetcher, orgPublicId: string, databaseId: string, body: QueryDatabaseRequest, actor: ActorContext, requestId: string) {
  return getOrPost<QueryDatabaseResponse>(pages, orgPublicId, `databases/${encodeURIComponent(databaseId)}/query`, actor, requestId, body);
}

/** The blocks of those of these pages the actor can open, by page id; null when pages-worker failed. */
export async function readablePageContents(
  pages: Fetcher,
  orgPublicId: string,
  pageIds: readonly string[],
  actor: ActorContext,
  requestId: string,
): Promise<{ blocks: Map<string, MarkdownBlock[]>; failed: number } | null> {
  const result = await readablePages<ReadablePageContentsResponse>(pages, orgPublicId, actor, requestId, { pageIds, content: true });
  if (!result.ok || !Array.isArray(result.value.pages)) return null;
  return { blocks: new Map(result.value.pages.map((p) => [p.pageId, p.blocks as MarkdownBlock[]])), failed: result.value.failed };
}

/** The member's open tasks, soonest due first (`GET …/my-tasks`); null when they could not be read. */
export async function myTasks(pages: Fetcher, orgPublicId: string, actor: ActorContext, requestId: string): Promise<MyTask[] | null> {
  try {
    const response = await pages.fetch(`${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/my-tasks`, { method: "GET", headers: actorHeaders(actor, requestId, false) });
    const result = await readEnvelope<MyTasksResponse>(response);
    return result.ok && Array.isArray(result.value.tasks) ? result.value.tasks : null;
  } catch {
    return null;
  }
}

// ── People and companies (KE-2) ──────────────────────────────

/** One meeting's people, to the member's own databases (`POST …/knowledge/fill`, which has no edge route), as that member. */
export function fillKnowledge(pages: Fetcher, orgPublicId: string, actor: ActorContext, requestId: string, body: FillKnowledgeRequest): Promise<PagesCallResult<FillKnowledgeResponse>> {
  return postKnowledge(pages, orgPublicId, "fill", actor, requestId, body);
}

/** One meeting's action items, to the tasks database it has for this member (KE-4). */
export function fillTasks(pages: Fetcher, orgPublicId: string, actor: ActorContext, requestId: string, body: FillTasksRequest): Promise<PagesCallResult<FillTasksResponse>> {
  return postKnowledge(pages, orgPublicId, "tasks", actor, requestId, body);
}

/** The member's to-dos that are tasks: read, added, changed, or moved there from the plain list (KE-5). */
export async function taskTodos(pages: Fetcher, orgPublicId: string, actor: ActorContext, requestId: string, body: TodosRequest): Promise<PagesCallResult<TodosResponse>> {
  const answer = await postKnowledge<TodosResponse>(pages, orgPublicId, "todos", actor, requestId, body);
  // Nothing of theirs is there: a guest, or a pages-worker from before KE-5, for the minutes of a deploy.
  return !answer.ok && answer.status === 404 ? { ok: true, value: {} } : answer;
}

/** What the member's own databases hold on the people of an invite (KE-6). */
export function briefSources(pages: Fetcher, orgPublicId: string, actor: ActorContext, requestId: string, body: BriefSourcesRequest): Promise<PagesCallResult<BriefSourcesResponse>> {
  return postKnowledge(pages, orgPublicId, "brief", actor, requestId, body);
}

/** Tells pages-worker that a workspace has notes to post to Slack (KX-6). Never throws. */
export async function wakeNotePosts(pages: Fetcher, orgPublicId: string, requestId: string): Promise<void> {
  try {
    const headers = actorHeaders({ subjectId: "meetings-worker", subjectType: "system", email: null }, requestId, false);
    headers.set("x-internal-caller", "meetings-worker");
    await (await pages.fetch(`${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/note-posts/wake`, { method: "POST", headers })).body?.cancel();
  } catch {
    // The sweeper wakes it again.
  }
}

// ── What the member applies in the chat (keeper-chat KH-4) ───

/** Sent on these writes instead: a page's history then says they came from the chat. Attribution, not authority, as above. */
export const CHAT_CALLER = "keeper-chat";

async function asChat<T>(pages: Fetcher, orgPublicId: string, method: "POST" | "DELETE", rest: string, actor: ActorContext, requestId: string, body?: unknown): Promise<PagesCallResult<T>> {
  try {
    const headers = actorHeaders(actor, requestId, body !== undefined);
    headers.set("x-internal-caller", CHAT_CALLER);
    const response = await pages.fetch(`${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/${rest}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return await readEnvelope<T>(response);
  } catch {
    return { ok: false, status: null, code: null };
  }
}

export const chatWrites = {
  blocks: (pages: Fetcher, org: string, pageId: string, body: AppendBlocksRequest, actor: ActorContext, requestId: string) =>
    asChat<AppendBlocksResponse>(pages, org, "POST", `pages/${encodeURIComponent(pageId)}/blocks`, actor, requestId, body),
  createPage: (pages: Fetcher, org: string, body: CreatePageRequest, actor: ActorContext, requestId: string) => asChat<CreatePageResponse>(pages, org, "POST", "pages", actor, requestId, body),
  restore: (pages: Fetcher, org: string, pageId: string, versionId: string, expectedSeq: number, actor: ActorContext, requestId: string) =>
    asChat<RestorePageVersionResponse>(pages, org, "POST", `pages/${encodeURIComponent(pageId)}/versions/${encodeURIComponent(versionId)}/restore?expectedSeq=${expectedSeq}`, actor, requestId),
  /** To the trash, while it is as it was made: with this title, and its document at this version. */
  trash: (pages: Fetcher, org: string, pageId: string, made: { title: string; seq: number }, actor: ActorContext, requestId: string) =>
    asChat<unknown>(pages, org, "DELETE", `pages/${encodeURIComponent(pageId)}?${new URLSearchParams({ untouchedSince: String(made.seq), title: made.title }).toString()}`, actor, requestId),
  rows: (pages: Fetcher, org: string, body: RowChangesRequest, actor: ActorContext, requestId: string) => asChat<RowChangesResponse>(pages, org, "POST", "row-changes", actor, requestId, body),
};

/** The member's About me page as Markdown, when they let Keeper read it (KE-8). A help, not a need: null when it cannot be read. */
export async function aboutMe(pages: Fetcher, orgPublicId: string, actor: ActorContext, requestId: string): Promise<string | null> {
  if (actor.agent || actor.subjectType !== "user") return null;
  const read = await postKnowledge<AboutMeTextResponse>(pages, orgPublicId, "about-text", actor, requestId, {});
  return read.ok ? read.value.text : null;
}

/** Where a draft of About me would go: the page, whether others can open it, and whether the member may make one. */
export async function aboutMePlace(pages: Fetcher, orgPublicId: string, actor: ActorContext, requestId: string): Promise<PagesCallResult<{ pageId: string | null; shared: boolean; canMake: boolean }>> {
  try {
    const now = await readEnvelope<KnowledgeResponse>(await pages.fetch(`${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/knowledge`, { method: "GET", headers: actorHeaders(actor, requestId, false) }));
    if (!now.ok) return now;
    return { ok: true, value: { pageId: now.value.about?.pageId ?? null, shared: now.value.about?.shared === true, canMake: now.value.canSetUp } };
  } catch {
    return { ok: false, status: null, code: null };
  }
}

/** Makes the member's About me page, or finds it, without changing whether it is read. Null when others can open it by now. */
export async function aboutMePage(pages: Fetcher, orgPublicId: string, actor: ActorContext, requestId: string): Promise<PagesCallResult<string | null>> {
  const now = await aboutMePlace(pages, orgPublicId, actor, requestId);
  if (!now.ok) return now;
  if (now.value.pageId) return { ok: true, value: now.value.shared ? null : now.value.pageId };
  try {
    const made = await readEnvelope<KnowledgeResponse>(
      await pages.fetch(`${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/knowledge/about`, { method: "PUT", headers: actorHeaders(actor, requestId, true), body: JSON.stringify({ use: false }) }),
    );
    if (!made.ok) return made;
    return made.value.about?.pageId ? { ok: true, value: made.value.about.pageId } : { ok: false, status: null, code: null };
  } catch {
    return { ok: false, status: null, code: null };
  }
}

async function postKnowledge<T>(pages: Fetcher, orgPublicId: string, what: "fill" | "tasks" | "brief" | "about-text" | "todos", actor: ActorContext, requestId: string, body: unknown): Promise<PagesCallResult<T>> {
  try {
    const headers = actorHeaders(actor, requestId, true);
    headers.set("x-internal-caller", INTERNAL_CALLER);
    const response = await pages.fetch(`${PAGES_ORIGIN}/v1/organizations/${encodeURIComponent(orgPublicId)}/knowledge/${what}`, { method: "POST", headers, body: JSON.stringify(body) });
    return await readEnvelope<T>(response);
  } catch {
    return { ok: false, status: null, code: null };
  }
}
