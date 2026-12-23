// keeper-knowledge KE-7 (design §6): a member shares a person or company of
// their own with a teamspace.
//
//   GET  /pages/{row}/share?teamspace=prj_…   what would be shared, and what the teamspace has already
//   POST /pages/{row}/share                   copies the fields named to the teamspace's row
//
// A copy, and only of the fields ticked: never the page's notes, the meetings
// or tasks it is linked to, or a column Keeper does not know. The private row
// is not touched and nothing the teamspace can read says that there is one.

import type { PropertyValue } from "@saas/contracts/databases";
import { KNOWLEDGE_COLUMNS, SHARE_ERROR_CODES, type ShareField, type SharePreviewResponse, type ShareRowResponse, type ValueChoice } from "@saas/contracts/knowledge";
import type { SqlExecutor } from "@saas/db/d1";
import { fills, relations, type DbProperty } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import type { PagesRepository } from "@saas/db/pages";
import { accessTo, atLeast, filterReadable, sectionAccess } from "../access.js";
import { denied, requireBindings, type PageRouteEnv } from "../authz.js";
import { stableUuid } from "../automations/run.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parseTeamspacePublicId, propertyPublicId, teamspacePublicId } from "../ids.js";
import { companyName } from "../knowledge/attendees.js";
import { FillLater, hashOf, inProcess } from "../knowledge/fill.js";
import { keyedRowId } from "../knowledge/removed.js";
import { readKnowledge, type RoleNow } from "../knowledge/roles.js";
import { keyForms, knownRow, type KnownRow } from "../knowledge/row.js";
import { cellText, isEmpty } from "../knowledge/values.js";
import { handleCreateRow, handleUpdateValues } from "./databases.js";
import { setUpTeamspacePeople } from "./knowledge.js";
import { handleUpdatePage } from "./pages.js";
import { relationOf } from "./relations.js";
import { readSmallJsonObject, withDatabase, type RouteContext } from "./shared.js";

interface Sharing {
  ctx: RouteContext;
  bindings: PageRouteEnv;
  repo: PagesRepository;
  executor: SqlExecutor;
  row: KnownRow;
  /** Keeper's columns in the member's own database. */
  own: RoleNow;
  teamspaceId: Uuid;
}

/** The company a private person is at: its name, and the domain that says which one it is. */
interface Employer {
  name: string;
  domain: string;
}

/** The caller, a member in person, with a row of their own and a teamspace they can edit in; else a 404. */
async function sharing(ctx: RouteContext, rowId: Uuid, teamspace: unknown, run: (s: Sharing) => Promise<Response>): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (actor.agent || actor.subjectType !== "user") return denied(requestId);
  if (!atLeast(await accessTo(bindings, actor, orgId, rowId, requestId), "edit")) return denied(requestId);
  const teamspaceId = typeof teamspace === "string" ? parseTeamspacePublicId(teamspace) : null;
  if (!teamspaceId) return validationError(requestId, { teamspaceId: ["Must be a teamspace id"] });
  const section = await sectionAccess(bindings, actor, orgId, teamspaceId, requestId);
  if (!atLeast(section.level, "edit") || !section.teamspace || section.teamspace.archivedAt) return denied(requestId);
  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const row = await knownRow(executor, repo, orgId, rowId);
    if (!row || !row.owners.includes(actor.subjectId)) return denied(requestId);
    const own = (await readKnowledge(executor, bindings, actor, orgId, requestId)).roles[row.role];
    if (!own || own.row.pageId !== row.databaseId) return denied(requestId);
    return run({ ctx, bindings, repo, executor, row, own, teamspaceId });
  });
}

async function employerOf({ ctx, bindings, repo, executor, row, own }: Sharing): Promise<Employer | null> {
  const relation = own.columns.get("company") && relationOf(own.columns.get("company")!);
  if (row.role !== "people" || !relation) return null;
  const [link] = await relations.listLinks(executor, ctx.orgId, relation.relation, relation.side, row.page.id, 1, 0);
  if (!link || (await filterReadable(bindings, ctx.actor, ctx.orgId, [link.id], (id) => id, ctx.requestId)).length === 0) return null;
  const company = await knownRow(executor, repo, ctx.orgId, link.id as Uuid);
  return company?.key ? { name: company.page.title, domain: company.key } : null;
}

/** The teamspace's row for this one: where it was shared before, else the one with the same address or domain. Only one the caller can edit. */
async function counterpart(s: Sharing, now: RoleNow | undefined): Promise<KnownRow | null> {
  const { ctx, bindings, repo, executor, row } = s;
  if (!now?.live) return null;
  const key = now.columns.get(row.role === "people" ? "email" : "domain");
  const shared = (await fills.sharesOf(executor, ctx.orgId, row.page.id)).filter((x) => x.teamspaceId === s.teamspaceId && x.databaseId === now.row.pageId).map((x) => x.id);
  const same = key && row.key ? (await fills.rowsByText(executor, ctx.orgId, now.row.pageId, key.id, keyForms(row.role, row.key))).filter((r) => !r.trashed).map((r) => r.id) : [];
  for (const id of [...shared, ...same]) {
    if (atLeast(await accessTo(bindings, ctx.actor, ctx.orgId, id as Uuid, ctx.requestId), "edit")) return knownRow(executor, repo, ctx.orgId, id as Uuid);
  }
  return null;
}

const FIELDS = {
  people: ["title", "email", "company", "role", "lastMet"],
  companies: ["title", "domain", "lastMet"],
} as const;

async function fieldsOf(s: Sharing, now: RoleNow | undefined, match: KnownRow | null, employer: Employer | null): Promise<ShareField[]> {
  const { row, own, ctx, executor } = s;
  const theirEmployer = async (): Promise<{ name: string; domain: string | null } | null> => {
    const relation = now?.columns.get("company") && relationOf(now.columns.get("company")!);
    if (!match || !relation) return null;
    const [link] = await relations.listLinks(executor, ctx.orgId, relation.relation, relation.side, match.page.id, 1, 0);
    const company = link ? await knownRow(executor, s.repo, ctx.orgId, link.id as Uuid) : null;
    return company && { name: company.page.title, domain: company.key };
  };
  const there = await theirEmployer();
  const sameCompany = Boolean(employer && there && (there.domain ? there.domain === employer.domain : there.name.trim().toLowerCase() === employer.name.trim().toLowerCase()));
  // Two of one name are told apart by their domains.
  const called = (c: { name: string; domain: string | null } | null) => c && (employer && there && !sameCompany && employer.name === there.name && c.domain ? `${c.name} (${c.domain})` : c.name);
  const text = (columns: ReadonlyMap<string, DbProperty> | undefined, of: KnownRow | null, key: string) => {
    const property = columns?.get(key);
    return property && of ? cellText(property, of.values.get(property.id)) : null;
  };
  const out: ShareField[] = [];
  for (const key of FIELDS[row.role]) {
    const fixed = key === "email" || key === "domain";
    const [mine, theirs] =
      key === "title" ? [row.page.title || null, match?.page.title || null] : key === "company" ? [called(employer), called(there)] : fixed ? [row.key, match?.key ?? null] : [text(own.columns, row, key), text(now?.columns, match, key)];
    if (mine === null) continue;
    out.push({
      key,
      name: key === "title" ? "Name" : KNOWLEDGE_COLUMNS[row.role].find((c) => c.key === key)!.name,
      mine,
      theirs,
      ...(fixed ? { fixed } : {}),
      // An address is the same however it is written; of two days they were met on, the later one stands.
      differs: theirs !== null && !fixed && key !== "lastMet" && (key === "company" ? !sameCompany : mine !== theirs),
    });
  }
  return out;
}

/** The teamspace has the database, and closed it to the caller. */
const closed = (now: RoleNow | undefined) => Boolean(now?.page && !now.live && !now.page.trashedAt);
const closedToYou = (requestId: string) => errorResponse("forbidden", "You cannot edit this teamspace's people and companies", 403, requestId);

async function teamRoles(s: Sharing) {
  return (await readKnowledge(s.executor, s.bindings, s.ctx.actor, s.ctx.orgId, s.ctx.requestId, teamspacePublicId(s.teamspaceId))).roles;
}

export function handleSharePreview(ctx: RouteContext, rowId: Uuid): Promise<Response> {
  return sharing(ctx, rowId, new URL(ctx.request.url).searchParams.get("teamspace"), async (s) => {
    const now = (await teamRoles(s))[s.row.role];
    if (closed(now)) return closedToYou(ctx.requestId);
    const match = await counterpart(s, now);
    const data: SharePreviewResponse = {
      ready: Boolean(now?.live),
      match: match && { pageId: pagePublicId(match.page.id), title: match.page.title },
      fields: await fieldsOf(s, now, match, await employerOf(s)),
    };
    return successResponse(data, ctx.requestId);
  });
}

export async function handleShareRow(ctx: RouteContext, rowId: Uuid): Promise<Response> {
  const { requestId, orgId } = ctx;
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const { fields, choices = {} } = body as { fields?: unknown; choices?: unknown };
  if (!Array.isArray(fields) || !fields.every((f) => typeof f === "string")) return validationError(requestId, { fields: ["Must name the fields to share"] });
  if (!isChoices(choices)) return validationError(requestId, { choices: ["Must say mine or theirs for each field"] });

  return sharing(ctx, rowId, body.teamspaceId, async (s) => {
    const { bindings, repo, executor, row, own, teamspaceId } = s;
    let roles = await teamRoles(s);
    if (closed(roles[row.role])) return closedToYou(requestId);
    if (!roles[row.role]?.live || (!roles.companies?.live && !closed(roles.companies))) {
      await setUpTeamspacePeople(ctx, bindings, repo, executor, teamspaceId);
      roles = await teamRoles(s);
    }
    const now = roles[row.role];
    if (!now?.live) throw new FillLater();
    const [match, employer] = [await counterpart(s, now), await employerOf(s)];
    const wanted = (await fieldsOf(s, now, match, employer)).filter((f) => f.fixed || fields.includes(f.key));
    const open = wanted.filter((f) => f.differs && !choices[f.key]).map((f) => f.key);
    if (open.length > 0) return errorResponse(SHARE_ERROR_CODES.CHOOSE, "Choose which value to keep where the two differ", 409, requestId, { fields: open });
    // A company that is the same one there already is not written again.
    const send = new Set(wanted.filter((f) => !(f.differs && choices[f.key] === "theirs") && !(f.key === "company" && f.theirs !== null && !f.differs)).map((f) => f.key));

    const values: Record<string, PropertyValue> = {};
    const remembered: Array<{ property: DbProperty; value: PropertyValue }> = [];
    for (const key of send) {
      const [from, to] = [own.columns.get(key), now.columns.get(key)];
      if (key === "title" || key === "company" || !from || !to) continue;
      const value = key === "email" || key === "domain" ? row.key : (row.values.get(from.id) ?? null);
      if (value === null || isEmpty(value)) continue;
      const theirs = match?.values.get(to.id);
      if (key === "lastMet") {
        const day = (v: PropertyValue | undefined) => (v && typeof v === "object" && !Array.isArray(v) ? (v as { start: string }).start.slice(0, 10) : "");
        if (day(theirs) >= day(value)) continue;
        // Keeper's to move on, as in the member's own row.
        remembered.push({ property: to, value: { start: day(value) } });
        values[propertyPublicId(to.id)] = { start: day(value) };
      } else if (key === "email" || key === "domain" ? isEmpty(theirs) : theirs !== value) values[propertyPublicId(to.id)] = value;
    }
    const works = now.columns.get("company");
    if (send.has("company") && employer && works && roles.companies?.live) {
      const id = await companyThere(s, roles.companies, employer);
      const relation = relationOf(works);
      if (match && relation) await fills.dropTrashedLinks(executor, orgId, relation, match.page.id);
      if (id) values[propertyPublicId(works.id)] = [pagePublicId(id)];
    }

    const at = new Date();
    const notes = async (id: string) => Promise.all(remembered.map(async (r) => fills.fillStatement(orgId, id, r.property.id, await hashOf(r.value), at)));
    const share = (id: string) => fills.shareStatement(orgId, row.page.id, teamspaceId, id, ctx.actor.subjectId, at);
    let sharedId: Uuid;
    if (match) {
      sharedId = match.page.id as Uuid;
      if (Object.keys(values).length > 0) await done(handleUpdateValues(inProcess(ctx, "PATCH", values, await notes(sharedId)), sharedId));
      if (send.has("title") && row.page.title && row.page.title !== match.page.title) await done(handleUpdatePage(inProcess(ctx, "PATCH", { title: row.page.title }), sharedId));
      const statement = share(sharedId);
      await executor.execute(statement.text, statement.params ?? []);
    } else {
      // Without its name it is called by its address: a row must be called something.
      const title = send.has("title") ? row.page.title : (row.key ?? "");
      sharedId = await freeRowId(repo, orgId, await keyedRowId(now.row.pageId, row.key ?? row.page.id));
      await done(handleCreateRow({ ...inProcess(ctx, "POST", { title, values }, [...(await notes(sharedId)), share(sharedId)]), rowId: sharedId }, now.row.pageId as Uuid));
    }
    return successResponse({ pageId: pagePublicId(sharedId), teamspaceId: teamspacePublicId(teamspaceId) } satisfies ShareRowResponse, requestId);
  });
}

export function isChoices(value: unknown): value is Record<string, ValueChoice> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && Object.values(value as object).every((v) => v === "mine" || v === "theirs");
}

/** A write through a route's own handler that must have happened. */
export async function done(response: Promise<Response>): Promise<void> {
  if (!(await response).ok) throw new FillLater();
}

/** The id a key gives a row, or the next one when that row is there already, in the trash too. */
async function freeRowId(repo: PagesRepository, orgId: Uuid, first: Uuid): Promise<Uuid> {
  let id = first;
  for (let n = 2; n < 20; n += 1) {
    const page = await repo.getPage(orgId, id);
    if (!page.ok && page.error.kind === "not_found") return id;
    if (!page.ok) throw new FillLater();
    id = await stableUuid(`knowledge:again:${n}:${first}`);
  }
  throw new FillLater();
}

/** The teamspace's row for the company, made with its name and domain when it has none. */
async function companyThere({ ctx, bindings, repo, executor }: Sharing, companies: RoleNow, employer: Employer): Promise<Uuid | null> {
  const key = companies.columns.get("domain");
  if (!key) return null;
  const known = (await fills.rowsByText(executor, ctx.orgId, companies.row.pageId, key.id, keyForms("companies", employer.domain))).filter((r) => !r.trashed);
  for (const { id } of known) if (atLeast(await accessTo(bindings, ctx.actor, ctx.orgId, id as Uuid, ctx.requestId), "view")) return id as Uuid;
  const id = await freeRowId(repo, ctx.orgId, await keyedRowId(companies.row.pageId, employer.domain));
  await done(handleCreateRow({ ...inProcess(ctx, "POST", { title: employer.name || companyName(employer.domain), values: { [propertyPublicId(key.id)]: employer.domain } }), rowId: id }, companies.row.pageId as Uuid));
  return id;
}
