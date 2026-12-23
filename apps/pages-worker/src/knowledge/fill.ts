// keeper-knowledge KE-2 (design §2): the people of one meeting become rows of
// the member's People and Companies, linked to each other and to the meeting.
//
// Each write is an ordinary request made in-process as the member, through the
// row routes' own handlers, so what Keeper may fill is what the member may
// write, automations run as for any row, and the history says the same.
//
// It is safe to repeat at any point. A row is found by address or domain, or
// has an id derived from the database and the address, so two meetings at once
// make one. What Keeper wrote is remembered in the same batch as the write
// (kp_row_fills); a value is only ever written where there is none and never
// was, or over what Keeper itself wrote.

import type { DateValue, PropertyValue } from "@saas/contracts/databases";
import { FILL_ATTENDEES_MAX, type FillKnowledgeRequest, type FillKnowledgeResponse } from "@saas/contracts/knowledge";
import type { SqlExecutor, SqlStatement } from "@saas/db/d1";
import { createDatabasesRepository, fills, relations, type DbProperty } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createSharingRepository, type Page, type PagesRepository } from "@saas/db/pages";
import { accessTo, atLeast } from "../access.js";
import type { PageRouteEnv } from "../authz.js";
import { handleCreateRow, handleUpdateValues } from "../handlers/databases.js";
import { handleUpdatePage } from "../handlers/pages.js";
import { relationOf } from "../handlers/relations.js";
import type { RouteContext } from "../handlers/shared.js";
import { orgPublicId, pagePublicId, propertyPublicId, teamspacePublicId } from "../ids.js";
import { readUsers } from "../inbox-email.js";
import { companyName, outsiders, type Person } from "./attendees.js";
import { keyedRowId } from "./removed.js";
import { isShared, readKnowledge, type RoleNow } from "./roles.js";

/** Rows made or changed in one request; the caller asks again for the rest. */
export const FILL_PER_REQUEST = 6;
const MEMBER_PAGES_MAX = 20;

/** Something could not be read or written now: answered 503, and asked again later. */
export class FillLater extends Error {}

interface Filling {
  ctx: RouteContext;
  bindings: PageRouteEnv;
  repo: PagesRepository;
  executor: SqlExecutor;
  meetingId: Uuid;
  day: string;
  endedAt: string;
  linked: Set<string>;
  /** Rows made or changed so far. */
  writes: number;
}

export async function hashOf(value: unknown): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value))));
  return [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function inProcess(ctx: RouteContext, method: string, body: unknown, withRow: readonly SqlStatement[] = []): RouteContext {
  return {
    ...ctx,
    request: new Request("https://pages.internal/fill", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    withRow,
  };
}

// ── Finding and making a row ─────────────────────────────────

/** The row for a key (an address, a domain): there, or null when a person removed it; undefined when there is none yet. */
async function findRow(f: Filling, now: RoleNow, keyColumn: DbProperty, keys: readonly string[], derived: Uuid): Promise<Uuid | null | undefined> {
  const { orgId } = f.ctx;
  const known = await fills.rowsByText(f.executor, orgId, now.row.pageId, keyColumn.id, keys);
  if (known[0] && !known[0].trashed) return known[0].id as Uuid;
  // Merged into another row, which has another address (KE-7).
  const merged = await fills.mergedInto(f.executor, orgId, now.row.pageId, derived);
  if (merged) return merged.trashed ? null : (merged.id as Uuid);
  if (known[0]) return null;
  const page = await f.repo.getPage(orgId, derived);
  // Its address was changed by hand, or it is in the trash.
  if (page.ok) return page.value.trashedAt || page.value.databaseId !== now.row.pageId ? null : derived;
  if (page.error.kind !== "not_found") throw new FillLater();
  // Made once and removed for good since.
  return (await fills.readFills(f.executor, orgId, derived)).has(fills.ROW_MADE) ? null : undefined;
}

async function makeRow(f: Filling, now: RoleNow, id: Uuid, title: string, values: ReadonlyMap<DbProperty, PropertyValue>): Promise<void> {
  const { ctx } = f;
  const at = new Date();
  const note = async (key: string, value: unknown) => fills.fillStatement(ctx.orgId, id, key, await hashOf(value), at);
  const withRow = [await note(fills.ROW_MADE, id), await note(fills.TITLE_FILL, title)];
  for (const [property, value] of values) withRow.push(await note(property.id, value));
  const body = { title, values: Object.fromEntries([...values].map(([p, v]) => [propertyPublicId(p.id), v])) };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await handleCreateRow({ ...inProcess(ctx, "POST", body, withRow), rowId: id }, now.row.pageId as Uuid);
    if (response.ok) {
      f.writes += 1;
      return;
    }
    // Another meeting made it at this moment, or took its place in the list.
    if ((await f.repo.getPage(ctx.orgId, id)).ok) return;
    if (response.status !== 409) break;
  }
  throw new FillLater();
}

// ── Filling a row that is there ──────────────────────────────

/** Writes what may be written of `wanted`: never over a person's value, nor where they cleared Keeper's. */
async function fillRow(f: Filling, id: Uuid, wanted: ReadonlyMap<DbProperty, PropertyValue>, name: { from: string; to: string } | null): Promise<void> {
  const { ctx } = f;
  const { orgId } = ctx;
  const written = await fills.readFills(f.executor, orgId, id);
  const read = await createDatabasesRepository(f.executor).readValues(orgId, [id]);
  if (!read.ok) throw new FillLater();
  const values = read.value.get(id) ?? new Map<string, PropertyValue>();
  const at = new Date();
  const change = new Map<DbProperty, PropertyValue>();
  const withRow: SqlStatement[] = [];
  for (const [property, value] of wanted) {
    const relation = relationOf(property);
    const stored = values.get(property.id) ?? null;
    const current: PropertyValue = relation
      ? (await relations.listLinks(f.executor, orgId, relation.relation, relation.side, id, 50, 0)).map((l) => pagePublicId(l.id))
      : stored;
    const empty = current === null || current === "" || (Array.isArray(current) && current.length === 0);
    const before = written.get(property.id);
    if (before === undefined ? !empty : empty || before !== (await hashOf(current))) continue;
    if (!empty && !isNewer(value, current)) continue;
    change.set(property, value);
    withRow.push(fills.unchangedStatement(orgId, id, property.id, stored === null ? null : JSON.stringify(stored)), fills.fillStatement(orgId, id, property.id, await hashOf(value), at));
  }
  if (change.size > 0) {
    const body = Object.fromEntries([...change].map(([p, v]) => [propertyPublicId(p.id), v]));
    const response = await handleUpdateValues(inProcess(ctx, "PATCH", body, withRow), id);
    if (!response.ok) throw new FillLater();
    f.writes += 1;
  }
  // Named by their address until a calendar says what they are called.
  if (name && written.get(fills.TITLE_FILL) === (await hashOf(name.from))) {
    const page = await f.repo.getPage(orgId, id);
    if (page.ok && page.value.title === name.from) {
      const response = await handleUpdatePage(inProcess(ctx, "PATCH", { title: name.to }), id);
      if (!response.ok) throw new FillLater();
      await f.executor.execute(...asCall(fills.fillStatement(orgId, id, fills.TITLE_FILL, await hashOf(name.to), at)));
      f.writes += 1;
    }
  }
}

const asCall = (s: SqlStatement): [string, unknown[]] => [s.text, s.params ?? []];

/** Over Keeper's own value only a later day goes: past meetings are read in any order, and a company stays as it was. */
function isNewer(value: PropertyValue, current: PropertyValue): boolean {
  const start = (v: PropertyValue) => (v && typeof v === "object" && !Array.isArray(v) ? (v as DateValue).start : null);
  const [next, last] = [start(value), start(current)];
  return next !== null && last !== null && next > last.slice(0, 10);
}

// ── A company, a person ──────────────────────────────────────

export const domainForms = (domain: string) => [domain, `www.${domain}`, `https://${domain}`, `http://${domain}`, `https://www.${domain}`, `https://${domain}/`, `https://www.${domain}/`, `@${domain}`];

async function company(f: Filling, now: RoleNow, domain: string): Promise<Uuid | null> {
  const key = now.columns.get("domain");
  if (!key) return null;
  const derived = await keyedRowId(now.row.pageId, domain);
  const found = await findRow(f, now, key, domainForms(domain), derived);
  if (found === null || (found && f.linked.has(found))) return found;
  const lastMet = now.columns.get("lastMet");
  const met = new Map<DbProperty, PropertyValue>(lastMet ? [[lastMet, { start: f.day }]] : []);
  if (found) await fillRow(f, found, met, null);
  else await makeRow(f, now, derived, companyName(domain), new Map<DbProperty, PropertyValue>([[key, domain], ...met]));
  const id = found ?? derived;
  await link(f, id);
  return id;
}

async function person(f: Filling, now: RoleNow, who: Person, employer: Uuid | null): Promise<void> {
  const key = now.columns.get("email");
  if (!key) return;
  const derived = await keyedRowId(now.row.pageId, who.email);
  const found = await findRow(f, now, key, [who.email], derived);
  if (found === null || (found && f.linked.has(found))) return;
  const [lastMet, works] = [now.columns.get("lastMet"), now.columns.get("company")];
  const more = new Map<DbProperty, PropertyValue>();
  if (lastMet) more.set(lastMet, { start: f.day });
  if (works && employer) more.set(works, [pagePublicId(employer)]);
  if (found) await fillRow(f, found, more, who.name ? { from: who.email, to: who.name } : null);
  else await makeRow(f, now, derived, who.name ?? who.email, new Map<DbProperty, PropertyValue>([[key, who.email], ...more]));
  await link(f, found ?? derived);
}

async function link(f: Filling, rowId: Uuid): Promise<void> {
  await f.executor.execute(...asCall(fills.linkRowStatement(f.ctx.orgId, rowId, f.meetingId, "meeting", "fill", f.endedAt)));
  f.linked.add(rowId);
}

// ── One meeting ──────────────────────────────────────────────

/** The addresses of everyone in the workspace; null when there are too many to read. Not knowing them is not the same as there being none. */
export async function colleagues(ctx: RouteContext, bindings: PageRouteEnv): Promise<Set<string> | null> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MEMBER_PAGES_MAX; page += 1) {
    const url = new URL(`https://membership.internal/v1/organizations/${orgPublicId(ctx.orgId)}/members?limit=100`);
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await bindings.membership
      .fetch(url.toString(), { method: "GET", headers: { "x-request-id": ctx.requestId, "x-actor-subject-id": ctx.actor.subjectId, "x-actor-subject-type": ctx.actor.subjectType } })
      .catch(() => null);
    if (!response?.ok) throw new FillLater();
    const body = (await response.json()) as { data?: { members?: Array<{ subjectId?: string }> }; meta?: { cursor?: string | null } };
    if (!Array.isArray(body.data?.members)) throw new FillLater();
    ids.push(...body.data.members.map((m) => String(m.subjectId ?? "")).filter((id) => id.startsWith("usr_")));
    cursor = body.meta?.cursor ?? null;
    if (!cursor) break;
  }
  if (cursor) return null;
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const known = await readUsers(ctx.env, ids.slice(i, i + 100), ctx.requestId);
    if (!known) throw new FillLater();
    for (const { email } of known.values()) out.add(email.toLowerCase());
  }
  return out;
}

export async function fillMeeting(ctx: RouteContext, bindings: PageRouteEnv, repo: PagesRepository, executor: SqlExecutor, meetingId: Uuid, request: FillKnowledgeRequest): Promise<FillKnowledgeResponse> {
  const { orgId, actor, requestId } = ctx;
  if (request.attendees.length > FILL_ATTENDEES_MAX) return { status: "done" };
  // Notes the member put in the trash, or cannot open any more, are not used.
  const page = await repo.getPage(orgId, meetingId);
  if (!page.ok && page.error.kind !== "not_found") throw new FillLater();
  if (!page.ok || page.value.trashedAt || !atLeast(await accessTo(bindings, actor, orgId, meetingId, requestId), "view")) return { status: "done" };

  const { roles } = await readKnowledge(executor, bindings, actor, orgId, requestId);
  // KE-7: a teamspace's rows are its own; the member's switch says nothing of them.
  const usable = async (r: RoleNow | undefined) =>
    r?.live && r.row.on && (request.past || r.row.since <= request.endedAt) &&
    // Opened to others since: what comes next is not theirs to see until the member says so.
    (r.row.sharedOk || !(await isShared(executor, orgId, r.row.pageId, actor.subjectId)))
      ? r
      : undefined;
  const people = await usable(roles.people);
  const companies = await usable(roles.companies);
  const team = await teamspaceRoles(ctx, bindings, executor, page.value);
  if (!people && !companies && !team) return { status: "off" };

  // Without the member's own address their colleagues would look like strangers.
  const self = (await readUsers(ctx.env, [actor.subjectId], requestId))?.get(actor.subjectId)?.email;
  if (!self) throw new FillLater();
  const own = [self, ...(request.ownAddress ? [request.ownAddress] : [])];
  // Before anyone is asked about: most meetings are between colleagues.
  if (outsiders(request.attendees, own, new Set()).length === 0) return { status: "done" };
  const inside = await colleagues(ctx, bindings);
  // A workspace too big to read whole: who is a colleague cannot be told, so nobody is added.
  if (!inside) return { status: "done" };
  const who = outsiders(request.attendees, own, inside);

  const f: Filling = { ctx, bindings, repo, executor, meetingId, day: request.day, endedAt: request.endedAt, linked: await fills.rowsLinkedTo(executor, orgId, meetingId, "meeting"), writes: 0 };
  const employers = new Map<string, Uuid | null>();
  for (const one of who) {
    if (f.writes >= FILL_PER_REQUEST) return { status: "more" };
    if (one.domain && companies && !employers.has(one.domain)) employers.set(one.domain, await company(f, companies, one.domain));
    if (people) await person(f, people, one, (one.domain && employers.get(one.domain)) || null);
  }
  if (team) {
    const domains = [...new Set(who.map((w) => w.domain).filter((d): d is string => d !== null))];
    for (const [now, column, keys] of [
      ...domains.map((d) => [team.companies, "domain", domainForms(d)] as const),
      ...who.map((w) => [team.people, "email", [w.email]] as const),
    ]) {
      if (f.writes >= FILL_PER_REQUEST) return { status: "more" };
      await metInTeamspace(f, now, column, keys);
    }
  }
  return people || companies ? { status: "done" } : { status: "off" };
}

/**
 * KE-7: the People and Companies of the teamspace the meeting's page is in,
 * when everyone there can open that page: what a shared row says of a meeting
 * is what its readers could have seen.
 */
async function teamspaceRoles(ctx: RouteContext, bindings: PageRouteEnv, executor: SqlExecutor, meeting: Page): Promise<{ people: RoleNow | undefined; companies: RoleNow | undefined } | null> {
  if (!meeting.teamspaceId) return null;
  const chain = await createSharingRepository(executor).chain(ctx.orgId, meeting.id as Uuid);
  if (!chain.ok) throw new FillLater();
  if (chain.value.restrictedAt) return null;
  const { roles } = await readKnowledge(executor, bindings, ctx.actor, ctx.orgId, ctx.requestId, teamspacePublicId(meeting.teamspaceId));
  const on = (r: RoleNow | undefined) => (r?.live && r.row.on ? r : undefined);
  const [people, companies] = [on(roles.people), on(roles.companies)];
  return people || companies ? { people, companies } : null;
}

/** Someone the teamspace knows already was met again. Nobody is added there: that is a member's to do. */
async function metInTeamspace(f: Filling, now: RoleNow | undefined, column: string, keys: readonly string[]): Promise<void> {
  const key = now?.columns.get(column);
  if (!now || !key) return;
  const { ctx } = f;
  let id = (await fills.rowsByText(f.executor, ctx.orgId, now.row.pageId, key.id, keys)).find((r) => !r.trashed)?.id ?? null;
  if (!id) {
    const merged = await fills.mergedInto(f.executor, ctx.orgId, now.row.pageId, await keyedRowId(now.row.pageId, keys[0]!));
    id = merged && !merged.trashed ? merged.id : null;
  }
  if (!id || f.linked.has(id) || !atLeast(await accessTo(f.bindings, ctx.actor, ctx.orgId, id as Uuid, ctx.requestId), "edit")) return;
  const lastMet = now.columns.get("lastMet");
  if (lastMet) await fillRow(f, id as Uuid, new Map<DbProperty, PropertyValue>([[lastMet, { start: f.day }]]), null);
  await link(f, id as Uuid);
}
