// keeper-knowledge KE-9: what a brief reads of earlier meetings, in one
// answer, as the member: the notes of the latest three, the member's own tasks
// that came from them, and pages close to them. What of it is worth a reminder
// is meetings-worker's to say.
//
// A page is close when those notes link to it, or when the member wrote on it
// in the last month and it names who is coming.

import type { MarkdownBlock } from "@saas/blocks/markdown";
import type { BriefSourcesRequest, BriefSourcesResponse } from "@saas/contracts/knowledge";
import type { SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import type { PagesRepository } from "@saas/db/pages";
import { filterReadable } from "../access.js";
import type { PageRouteEnv } from "../authz.js";
import { readExpandedContent } from "../handlers/doc.js";
import type { RouteContext } from "../handlers/shared.js";
import { pagePublicId, parsePagePublicId } from "../ids.js";
import { buildMatch } from "../search.js";
import { FillLater } from "./fill.js";
import { tasksFrom } from "./todos.js";

/** Meetings named in a brief, and how many of them are read. */
const MEETINGS_MAX = 5;
export const NOTES_READ = 3;
const LINKED_MAX = 4;
const NAMED_MAX = 3;
const TOPICS_MAX = 3;
const CANDIDATES = 40;
const RECENT_MS = 30 * 24 * 60 * 60_000;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** Whether a page found by a first name is about that person: in its title, or with the whole name in its words. */
export function namesPerson(title: string, snippet: string, name: string): boolean {
  const words = wordsOf(name);
  const first = words[0];
  if (!first) return false;
  // A name is written with a capital, in scripts that have them: "Will", not "what we will do".
  const capital = first[0]!.toUpperCase() + first.slice(1);
  if ((title.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).some((w) => w === capital || w === first.toUpperCase())) return true;
  return words.length > 1 && ` ${wordsOf(snippet).join(" ")} `.includes(` ${words.join(" ")} `);
}

/** Nothing in it but the line of who was invited, which a page made from an invite begins with. */
function isUnused(blocks: readonly MarkdownBlock[]): boolean {
  return blocks.every((b) => {
    if ((b.children ?? []).length > 0 || !["paragraph", "heading", "bulletListItem", "checkListItem"].includes(b.type)) return false;
    const parts = Array.isArray(b.content) ? b.content : [];
    if (parts.some((p) => p.type !== "text")) return false;
    const text = parts.map((p) => (p as { text?: string }).text ?? "").join("").trim();
    return text === "" || text.startsWith("Attendees: ");
  });
}

export async function remember(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  executor: SqlExecutor,
  request: BriefSourcesRequest,
  known: BriefSourcesResponse,
): Promise<BriefSourcesResponse> {
  const { orgId, actor, requestId } = ctx;
  const may = <T>(items: readonly T[], id: (item: T) => string) => filterReadable(bindings, actor, orgId, items, id, requestId);
  const except = request.exceptPageId ? parsePagePublicId(request.exceptPageId) : null;

  const read = async (id: Uuid): Promise<MarkdownBlock[] | null> => {
    const content = await readExpandedContent({ bindings, executor, repo, actor, orgId, requestId }, id);
    return content.ok ? (content.value.blocks as MarkdownBlock[]) : null;
  };

  // The member's own meetings, with those their databases know of.
  const have = new Set(known.meetings.map((m) => m.pageId));
  const asked = (request.earlier ?? []).flatMap(({ pageId, at, recorded }) => {
    const id = parsePagePublicId(pageId);
    return id && id !== except && !have.has(pageId) ? [{ id, at, recorded }] : [];
  });
  const all = [...known.meetings.map((m) => ({ id: parsePagePublicId(m.pageId)!, at: m.at, recorded: true })), ...(await may(asked, (m) => m.id))].sort((a, b) => b.at.localeCompare(a.at));
  const meetings: BriefSourcesResponse["meetings"] = [];
  const notes: NonNullable<BriefSourcesResponse["notes"]> = [];
  const ids: Uuid[] = [];
  for (const { id, at, recorded } of all) {
    if (meetings.length === MEETINGS_MAX) break;
    const page = await repo.getPage(orgId, id);
    if (!page.ok && page.error.kind !== "not_found") throw new FillLater();
    if (!page.ok || page.value.trashedAt) continue;
    const blocks = !recorded || notes.length < NOTES_READ ? await read(id) : null;
    // A notepad that was opened and not used: the meeting was not held, or nothing is known of it.
    if (!recorded && (!blocks || isUnused(blocks))) continue;
    const meeting = { pageId: pagePublicId(id), title: page.value.title, at };
    meetings.push(meeting);
    if (blocks && notes.length < NOTES_READ) {
      notes.push({ ...meeting, blocks });
      ids.push(id);
    }
  }

  // ── Pages close to them ──
  const close = new Map<string, string>();
  const linked = await executor.execute<{ id: string; title: string | null }>(
    `SELECT DISTINCT p.id, p.title FROM kp_links l JOIN kp_pages p ON p.id = l.target_page_id AND p.org_id = $1 AND p.kind = 'page' AND p.trashed_at IS NULL
      WHERE l.org_id = $1 AND l.source_page_id IN (SELECT value FROM json_each($2)) AND NOT EXISTS (SELECT 1 FROM kg_meetings m WHERE m.org_id = $1 AND m.page_id = p.id)
      ORDER BY p.updated_at DESC, p.id LIMIT 20`,
    [orgId, JSON.stringify(ids)],
  );
  for (const row of linked.rows.slice(0, LINKED_MAX)) close.set(row.id, row.title ?? "");
  const since = Date.now() - RECENT_MS;
  for (const topic of (request.topics ?? []).slice(0, TOPICS_MAX)) {
    const match = buildMatch(orgId, wordsOf(topic)[0] ?? "");
    if (!match) continue;
    const found = await repo.searchPages(orgId, match, CANDIDATES, 0, null, { onlyPlainPages: true });
    if (!found.ok) throw new FillLater();
    const named = found.value.filter(({ page, snippet }) => page.updatedBy === actor.subjectId && page.updatedAt.getTime() >= since && namesPerson(page.title, snippet, topic));
    if (named.length === 0) continue;
    const recorded = new Set((await executor.execute<{ page_id: string }>(`SELECT page_id FROM kg_meetings WHERE org_id = $1 AND page_id IN (SELECT value FROM json_each($2))`, [orgId, JSON.stringify(named.map((n) => n.page.id))])).rows.map((r) => r.page_id));
    for (const { page } of named) if (close.size < LINKED_MAX + NAMED_MAX && !recorded.has(page.id)) close.set(page.id, page.title);
  }
  if (except) close.delete(except);
  const near: NonNullable<BriefSourcesResponse["near"]> = [];
  for (const [id, title] of await may([...close], ([id]) => id)) {
    const blocks = await read(id as Uuid);
    if (blocks) near.push({ pageId: pagePublicId(id), title, blocks });
  }

  return { ...known, meetings, notes, near, todos: await tasksFrom({ ctx, bindings, repo, executor }, ids) };
}
