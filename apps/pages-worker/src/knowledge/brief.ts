// keeper-knowledge KE-6 (design §5): what the member's own databases hold on
// the people of an invite: their rows, the meetings they were in, the tasks
// still open with them. Only reads; nobody is added and nobody looked up.

import { STATUS_GROUPS } from "@saas/contracts/databases";
import type { BriefPerson, BriefSourcesRequest, BriefSourcesResponse } from "@saas/contracts/knowledge";
import type { SqlExecutor } from "@saas/db/d1";
import { fills } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import type { PagesRepository } from "@saas/db/pages";
import { filterReadable } from "../access.js";
import type { PageRouteEnv } from "../authz.js";
import { relationOf } from "../handlers/relations.js";
import type { RouteContext } from "../handlers/shared.js";
import { pagePublicId, parsePagePublicId } from "../ids.js";
import { readUsers } from "../inbox-email.js";
import { companyName, domainOf, outsiders, type Person } from "./attendees.js";
import { FillLater, colleagues, domainForms } from "./fill.js";
import { keyedRowId } from "./removed.js";
import { readKnowledge, type RoleNow } from "./roles.js";

/** A brief of more people than this is a list nobody reads. */
export const BRIEF_PEOPLE_MAX = 10;
const MEETINGS_MAX = 5;
const TASKS_MAX = 5;
/** Read for each person, so that some are left when others may not be opened. */
const LINKS_PER_ROW = 20;
const COMPLETE_FROM = STATUS_GROUPS.indexOf("Complete") * 1000;

/** The one live row with this in its key column. */
async function rowBy(executor: SqlExecutor, orgId: string, now: RoleNow | undefined, column: string, keys: readonly string[]): Promise<Uuid | null> {
  const key = now?.live ? now.columns.get(column) : undefined;
  if (!now || !key) return null;
  const found = await fills.rowsByText(executor, orgId, now.row.pageId, key.id, keys);
  if (found[0] && !found[0].trashed) return found[0].id as Uuid;
  const merged = await fills.mergedInto(executor, orgId, now.row.pageId, await keyedRowId(now.row.pageId, keys[0]!));
  return merged && !merged.trashed ? (merged.id as Uuid) : null;
}

export async function briefSources(ctx: RouteContext, bindings: PageRouteEnv, repo: PagesRepository, executor: SqlExecutor, request: BriefSourcesRequest): Promise<BriefSourcesResponse> {
  const { orgId, actor, requestId } = ctx;
  const out: BriefSourcesResponse = { outside: false, people: [], meetings: [], tasks: [], pages: [] };
  const named = (request.pages ?? []).map((p) => parsePagePublicId(p)).filter((id): id is Uuid => id !== null);
  const titleOf = async (id: Uuid): Promise<string | null> => {
    const page = await repo.getPage(orgId, id);
    if (!page.ok && page.error.kind !== "not_found") throw new FillLater();
    return page.ok && !page.value.trashedAt ? page.value.title : null;
  };
  for (const id of await filterReadable(bindings, actor, orgId, named, (p) => p, requestId)) {
    const title = await titleOf(id);
    if (title !== null) out.pages.push({ pageId: pagePublicId(id), title });
  }

  // Without the member's own address their colleagues would look like strangers.
  const self = (await readUsers(ctx.env, [actor.subjectId], requestId))?.get(actor.subjectId)?.email;
  if (!self) throw new FillLater();
  const own = [self, ...(request.ownAddress ? [request.ownAddress] : [])];
  let who: Person[] = outsiders(request.attendees, own, new Set());
  if (who.length > 0) {
    const inside = await colleagues(ctx, bindings);
    // Too many to read: who is a colleague cannot be told, so nobody is called an outsider.
    who = inside ? outsiders(request.attendees, own, inside) : [];
  }
  out.outside = who.length > 0;
  if (who.length === 0) {
    if (!request.ask) return out;
    // Asked for: the colleagues, as the invite has them.
    const mine = new Set(own.map((a) => a.toLowerCase()));
    const seen = new Set<string>();
    for (const a of request.attendees) {
      const email = (a.email ?? "").trim().toLowerCase();
      if (!domainOf(email) || mine.has(email) || seen.has(email)) continue;
      seen.add(email);
      who.push({ email, name: a.name?.trim() || null, domain: null });
    }
  }
  who = who.slice(0, BRIEF_PEOPLE_MAX);

  const { roles } = await readKnowledge(executor, bindings, actor, orgId, requestId);
  const companies = new Map<string, Promise<NonNullable<BriefPerson["company"]>>>();
  const companyOf = (domain: string) => {
    const known = companies.get(domain);
    if (known) return known;
    const read = (async () => {
      const id = await rowBy(executor, orgId, roles.companies, "domain", domainForms(domain));
      return { name: (id && (await titleOf(id))) || companyName(domain), pageId: id && pagePublicId(id) };
    })();
    companies.set(domain, read);
    return read;
  };
  const rows: Uuid[] = [];
  for (const one of who) {
    const id = await rowBy(executor, orgId, roles.people, "email", [one.email]);
    if (id) rows.push(id);
    const title = id && (await titleOf(id));
    out.people.push({ name: title && title !== one.email ? title : one.name, email: one.email, pageId: id && pagePublicId(id), company: one.domain ? await companyOf(one.domain) : null });
  }
  const employers = (await Promise.all(companies.values())).map((c) => c.pageId && parsePagePublicId(c.pageId)).filter((id): id is Uuid => Boolean(id));

  // The last meetings with these people; with someone else of their company only when there is none.
  const except = request.exceptPageId ? parsePagePublicId(request.exceptPageId) : null;
  for (const group of [rows, employers]) {
    if (out.meetings.length > 0) break;
    const found = new Map<string, { title: string; at: string }>();
    for (const id of group) {
      for (const { page, kind, at } of await fills.linkedPages(executor, orgId, id, LINKS_PER_ROW)) {
        if (kind === "meeting" && page.id !== except && at < request.before) found.set(page.id, { title: page.title, at });
      }
    }
    const readable = await filterReadable(bindings, actor, orgId, [...found], ([id]) => id, requestId);
    out.meetings = readable
      .sort(([, a], [, b]) => b.at.localeCompare(a.at))
      .slice(0, MEETINGS_MAX)
      .map(([id, m]) => ({ pageId: pagePublicId(id), ...m }));
  }

  const tasks = roles.tasks;
  if (tasks?.live) {
    const open = new Map<string, { title: string; due: string | null }>();
    const columns = { status: tasks.columns.get("status")?.id ?? null, due: tasks.columns.get("due")?.id ?? null, completeFrom: COMPLETE_FROM };
    for (const [key, ids] of [["person", rows], ["company", employers]] as const) {
      const property = tasks.columns.get(key);
      const via = property && relationOf(property);
      if (!via || ids.length === 0) continue;
      for (const t of await fills.openTasksLinkedTo(executor, orgId, tasks.row.pageId, via, ids, columns, TASKS_MAX * 2)) open.set(t.id, t);
    }
    out.tasks = (await filterReadable(bindings, actor, orgId, [...open], ([id]) => id, requestId))
      .sort(([, a], [, b]) => (a.due ?? "9999").localeCompare(b.due ?? "9999"))
      .slice(0, TASKS_MAX)
      .map(([id, t]) => ({ pageId: pagePublicId(id), databaseId: pagePublicId(tasks.row.pageId), title: t.title, due: t.due }));
  }
  return out;
}
