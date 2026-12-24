// keeper-knowledge KE-4 (design §4): the action items of a meeting's notes
// become rows of a tasks database: the meeting's teamspace's, when it has one
// the member can edit, else the member's own.
//
// An item is added once. Its row's id is derived from the database, the
// meeting and the words, so asking again finds it; notes written again rarely
// use the same words, so an item that says nearly the same as a task this
// meeting made is that task. A task that is there is never touched: not
// reopened, not renamed, not dated.

import type { PropertyValue } from "@saas/contracts/databases";
import { STATUS_GROUPS } from "@saas/contracts/databases";
import type { ActionItemInput, ActionItemState, FillTasksRequest, FillTasksResponse } from "@saas/contracts/knowledge";
import type { SqlExecutor } from "@saas/db/d1";
import { fills } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import type { Page, PagesRepository } from "@saas/db/pages";
import { accessTo, atLeast } from "../access.js";
import type { PageRouteEnv } from "../authz.js";
import { stableUuid } from "../automations/run.js";
import { handleCreateRow } from "../handlers/databases.js";
import type { RouteContext } from "../handlers/shared.js";
import { pagePublicId, propertyPublicId, teamspacePublicId } from "../ids.js";
import { workspaceSlugAs } from "../inbox-email.js";
import { FillLater } from "./fill.js";
import { isShared, readKnowledge, type RoleNow } from "./roles.js";

export const TASK_KIND = "task";
const TITLE_MAX = 500;

/** A task's words, for telling whether two are the same. */
export function taskWords(text: string): string {
  return text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** How much two tasks say the same, 0 to 1. */
export function sameness(a: string, b: string): number {
  const [x, y] = [new Set(taskWords(a).split(" ")), new Set(taskWords(b).split(" "))];
  const both = [...x].filter((w) => y.has(w)).length;
  return both / (x.size + y.size - both);
}

export const momentOf = (ms: number | null): string => {
  if (ms === null || ms < 0) return "";
  const s = Math.floor(ms / 1000);
  return `#t=${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/** The words nearly the same, or the same moment and much the same words. */
export function isSameTask(item: Pick<ActionItemInput, "task" | "ms">, row: { title: string; url: string | null }): boolean {
  const alike = sameness(item.task, row.title);
  const moment = momentOf(item.ms);
  return alike >= 0.8 || (moment !== "" && (row.url ?? "").endsWith(moment) && alike >= 0.3);
}

/** Where this meeting's tasks go for this member, or null. */
async function placeFor(ctx: RouteContext, bindings: PageRouteEnv, executor: SqlExecutor, meeting: Page): Promise<{ now: RoleNow; owner: string } | null> {
  const { actor, orgId, requestId } = ctx;
  if (meeting.teamspaceId) {
    const owner = teamspacePublicId(meeting.teamspaceId);
    const team = (await readKnowledge(executor, bindings, actor, orgId, requestId, owner)).roles.tasks;
    if (team?.live && team.row.on) return { now: team, owner };
  }
  const own = (await readKnowledge(executor, bindings, actor, orgId, requestId)).roles.tasks;
  if (!own?.live || !own.row.on) return null;
  if (!own.row.sharedOk && (await isShared(executor, orgId, own.row.pageId, actor.subjectId))) return null;
  return { now: own, owner: actor.subjectId };
}

/** What a new task starts with, of the columns that are there. */
async function valuesFor(ctx: RouteContext, executor: SqlExecutor, now: RoleNow, meeting: Page, item: ActionItemInput, link: string): Promise<Record<string, PropertyValue>> {
  const out: Record<string, PropertyValue> = {};
  const set = (key: string, value: PropertyValue) => {
    const property = now.columns.get(key);
    if (property && value !== null) out[propertyPublicId(property.id)] = value;
  };
  const first = now.columns.get("status")?.config.options?.find((o) => (o.group ?? "To-do") === STATUS_GROUPS[0]);
  set("status", first?.id ?? null);
  set("due", item.due ? { start: item.due } : null);
  if (item.mine) set("assignee", [ctx.actor.subjectId]);
  set("from", link ? `${link}${momentOf(item.ms)}` : null);
  // Who it is with, when the meeting leaves no doubt: the one they name, or the only one there was.
  const people = now.columns.get("person") ? await peopleOf(executor, ctx.orgId, now, "person", meeting.id) : [];
  const owner = taskWords(item.owner).split(" ")[0] ?? "";
  const named = people.filter((p) => owner !== "" && taskWords(p.title).split(" ")[0] === owner);
  const who = named.length === 1 ? named[0]! : item.mine && people.length === 1 ? people[0]! : null;
  set("person", who ? [pagePublicId(who.id)] : null);
  const companies = now.columns.get("company") ? await peopleOf(executor, ctx.orgId, now, "company", meeting.id) : [];
  set("company", companies.length === 1 ? [pagePublicId(companies[0]!.id)] : null);
  return out;
}

/** The people, or companies, this meeting is linked to in the database the task's column leads to. */
async function peopleOf(executor: SqlExecutor, orgId: string, now: RoleNow, key: string, meetingId: string) {
  const target = now.columns.get(key)!.config.targetDatabaseId;
  const hex = target?.slice(3) ?? "";
  const databaseId = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  return fills.liveRowsOf(executor, orgId, databaseId, meetingId, "meeting");
}

export async function fillTasks(ctx: RouteContext, bindings: PageRouteEnv, repo: PagesRepository, executor: SqlExecutor, meetingId: Uuid, request: FillTasksRequest): Promise<FillTasksResponse | null> {
  const { orgId, actor, requestId } = ctx;
  const meeting = await repo.getPage(orgId, meetingId);
  if (!meeting.ok && meeting.error.kind !== "not_found") throw new FillLater();
  if (!meeting.ok || meeting.value.trashedAt || !atLeast(await accessTo(bindings, actor, orgId, meetingId, requestId), "view")) return null;
  const place = await placeFor(ctx, bindings, executor, meeting.value);
  const states: ActionItemState[] = request.items.map(() => "new");
  if (!place) return { place: null, states };
  const { now, owner } = place;
  const databaseId = now.row.pageId as Uuid;

  const known = await fills.rowsOf(executor, orgId, databaseId, meetingId, TASK_KIND);
  const taken = new Set<string>();
  let link: string | null = null;
  for (const [i, item] of request.items.entries()) {
    const id = await stableUuid(`task:${databaseId}:${meetingId}:${taskWords(item.task)}`);
    const page = await repo.getPage(orgId, id);
    if (!page.ok && page.error.kind !== "not_found") throw new FillLater();
    if (page.ok) {
      states[i] = page.value.trashedAt ? "removed" : "there";
      taken.add(id);
      continue;
    }
    if ((await fills.readFills(executor, orgId, id)).has(fills.ROW_MADE)) {
      states[i] = "removed";
      continue;
    }
    const same = known.find((r) => !taken.has(r.id) && isSameTask(item, r));
    if (same) {
      taken.add(same.id);
      states[i] = same.trashed ? "removed" : "there";
      continue;
    }
    const wanted = request.add === "mine" ? item.mine : Array.isArray(request.add) && request.add.includes(i);
    if (!wanted) continue;
    if (link === null) {
      const slug = ctx.env.APP_ORIGIN ? await workspaceSlugAs(ctx.env, orgId, actor, requestId) : null;
      link = slug ? `${ctx.env.APP_ORIGIN!.replace(/\/+$/, "")}/w/${encodeURIComponent(slug)}/p/${pagePublicId(meetingId)}` : "";
    }
    const at = new Date();
    const body = { title: item.task.slice(0, TITLE_MAX), values: await valuesFor(ctx, executor, now, meeting.value, item, link) };
    const made = await addRow(ctx, repo, databaseId, id, body, [
      fills.fillStatement(orgId, id, fills.ROW_MADE, "", at),
      fills.linkRowStatement(orgId, id, meetingId, TASK_KIND, "notes", at.toISOString()),
    ]);
    if (!made) throw new FillLater();
    taken.add(id);
    states[i] = "there";
  }
  return { place: { databaseId: pagePublicId(databaseId), title: now.page!.title, teamspace: owner !== actor.subjectId }, states };
}

async function addRow(ctx: RouteContext, repo: PagesRepository, databaseId: Uuid, id: Uuid, body: unknown, withRow: NonNullable<RouteContext["withRow"]>): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const request = new Request("https://pages.internal/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const response = await handleCreateRow({ ...ctx, request, rowId: id, withRow }, databaseId);
    if (response.ok || (await repo.getPage(ctx.orgId, id)).ok) return true;
    if (response.status !== 409) return false;
  }
  return false;
}
