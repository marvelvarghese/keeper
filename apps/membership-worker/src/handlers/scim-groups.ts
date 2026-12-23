// keeper-teams KT-7 (design §6): groups an identity provider manages.
//
//   GET/POST              /scim/v2/{org}/Groups
//   GET/PUT/PATCH/DELETE  /scim/v2/{org}/Groups/{grp}
//
// Only from api-edge, which has checked the token and that it is this
// workspace's. SCIM sees and changes the groups it made; one made in Keeper
// stays Keeper's, and its name is taken. A group holds people who are off too,
// who have nothing of it until they are back in the workspace. A provider that
// names somebody who has never been in the workspace is not told, and they are
// left out until they are provisioned and the group is sent again.

import { readScimBody, readScimCaller, readScimPatch, readScimQuery, SCIM_GROUP, scimError, scimField, scimLeavesOut, scimList, scimReply, scimValues, type ScimBody, type ScimCaller, type ScimReply } from "@saas/contracts/scim";
import { createSqlExecutor } from "@saas/db/d1";
import { EVENT_PARAMS, eventWithAuditStatements } from "@saas/db/events";
import { asUuid, type Uuid } from "@saas/db/ids";
import { createGroupsRepository, type Group, type GroupChange, type GroupMember, type GroupsRepository, type RecordGroupChange } from "@saas/db/membership";
import type { Env } from "../env.js";
import { notFound as noRoute } from "../http.js";
import { parseOrgPublicId } from "../ids.js";
import type { ActorContext } from "../router.js";
import { recheckTeamspaces } from "../teamspace-recheck.js";
import { recordGroupChange } from "./groups.js";
import { changeEvent } from "./project-members.js";

const GROUP_ID_RE = /^grp_[0-9a-f]{32}$/;
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
/** Longer than Keeper's own groups may have: Entra ID allows 256, and a group it cannot push is out of step for good. */
const NAME_MAX = 256;
const EXTERNAL_ID_MAX = 256;
const TRIES = 4;

export const isScimGroupsPath = (pathname: string): boolean => /^\/scim\/v2\/[^/]+\/Groups(?:\/[^/]+)?$/.test(pathname);

interface Ctx extends ScimCaller {
  env: Env;
  requestId: string;
  orgId: Uuid;
  actor: ActorContext;
  repo: GroupsRepository;
  params: URLSearchParams;
}

export async function handleScimGroups(request: Request, env: Env, requestId: string): Promise<Response> {
  const url = new URL(request.url);
  const caller = readScimCaller("Groups", url, request.headers);
  if (!caller) return noRoute(requestId, url.pathname);
  const reply = await answer(request, env, requestId, caller, url.searchParams).catch(() => scimError(requestId, 500, "Something went wrong. Try again"));
  return new Response(reply.body, reply);
}

async function answer(request: Request, env: Env, requestId: string, caller: ScimCaller, params: URLSearchParams): Promise<ScimReply> {
  const orgId = parseOrgPublicId(caller.orgParam);
  if (!orgId) return missing(requestId);
  if (!env.PLATFORM_DB) return unavailable(requestId);
  const ctx: Ctx = {
    ...caller, env, requestId, orgId, params,
    actor: { subjectId: caller.tokenId, subjectType: "scim" },
    repo: createGroupsRepository(createSqlExecutor(env.PLATFORM_DB), { managed: true }),
  };
  if (!caller.id) {
    if (request.method === "GET") return list(ctx);
    return request.method === "POST" ? create(ctx, await readScimBody(request)) : notAllowed(requestId);
  }
  if (!GROUP_ID_RE.test(caller.id)) return missing(requestId);
  const group = await ctx.repo.get(orgId, caller.id);
  if (!group.ok) return unavailable(requestId);
  if (!group.value || group.value.scimId === null) return missing(requestId);
  switch (request.method) {
    case "GET":
      return show(ctx, group.value);
    case "PUT":
      return replace(ctx, group.value, await readScimBody(request));
    case "PATCH":
      return patch(ctx, group.value, await readScimBody(request));
    case "DELETE":
      return remove(ctx, group.value);
    default:
      return notAllowed(requestId);
  }
}

const missing = (requestId: string) => scimError(requestId, 404, "No such group");
const unavailable = (requestId: string) => scimError(requestId, 503, "Keeper can't answer now. Try again");
const notAllowed = (requestId: string) => scimError(requestId, 405, "Not supported");
const badBody = (requestId: string) => scimError(requestId, 400, "The request is not a SCIM resource, or is too large", "invalidSyntax");

/** The reply of a change that was not made; null when it was. */
function refused(ctx: Ctx, change: GroupChange): ScimReply | null {
  switch (change.kind) {
    case "done":
    case "unchanged":
      return null;
    case "name_taken":
      return scimError(ctx.requestId, 409, "The workspace has a group with this name or externalId", "uniqueness");
    case "limit":
      return scimError(ctx.requestId, 400, "The workspace has as many groups, or the group as many people, as it can", "invalidValue");
    case "stale":
      return scimError(ctx.requestId, 409, "The group is being changed. Try again");
    default:
      return missing(ctx.requestId);
  }
}

// ── Reading ─────────────────────────────────────────────────────────────────

const leavesMembersOut = (ctx: Ctx) => scimLeavesOut(ctx.params, "members");

/** `members`: null when the provider does not want them. */
function resource(ctx: Ctx, group: Group, members: readonly GroupMember[] | null): Record<string, unknown> {
  return {
    schemas: [SCIM_GROUP],
    id: group.id,
    // Without one of the provider's, Keeper's own id stands in.
    ...(group.scimId !== null && group.scimId !== group.id ? { externalId: group.scimId } : {}),
    displayName: group.name,
    ...(members ? { members: members.map((m) => ({ value: m.userId, $ref: `${ctx.base}/Users/${m.userId}` })) } : {}),
    meta: { resourceType: "Group", created: group.createdAt.toISOString(), lastModified: group.updatedAt.toISOString(), location: `${ctx.base}/Groups/${group.id}` },
  };
}

async function show(ctx: Ctx, group: Group, status = 200): Promise<ScimReply> {
  const members = leavesMembersOut(ctx) ? null : await ctx.repo.members(ctx.orgId, group.id);
  if (members && !members.ok) return unavailable(ctx.requestId);
  return scimReply(resource(ctx, group, members && members.value), ctx.requestId, status, status === 201 ? { location: `${ctx.base}/Groups/${group.id}` } : {});
}

/** The group as it is now. */
async function showAgain(ctx: Ctx, groupId: string, status = 200): Promise<ScimReply> {
  const group = await ctx.repo.get(ctx.orgId, groupId);
  if (!group.ok) return unavailable(ctx.requestId);
  return group.value ? show(ctx, group.value, status) : missing(ctx.requestId);
}

async function list(ctx: Ctx): Promise<ScimReply> {
  const query = readScimQuery(ctx.params, ["displayName", "externalId", "id"]);
  if (!query) return scimError(ctx.requestId, 400, "Only displayName, externalId or id eq \"…\" is supported", "invalidFilter");
  const { filter } = query;
  const by = { displayName: "name", externalId: "scimId", id: "id" } as const;
  const found = await ctx.repo.listManaged(ctx.orgId, filter && { by: by[filter.attribute as keyof typeof by], value: filter.value }, query.startIndex - 1, query.count);
  if (!found.ok) return unavailable(ctx.requestId);
  const { groups, total } = found.value;
  const members = leavesMembersOut(ctx) ? null : await ctx.repo.membersOf(ctx.orgId, groups.map((g) => g.id));
  if (members && !members.ok) return unavailable(ctx.requestId);
  return scimList(groups.map((g) => resource(ctx, g, members && (members.value.get(g.id) ?? []))), total, query.startIndex, ctx.requestId);
}

// ── What a request says ─────────────────────────────────────────────────────

const readName = (value: unknown): string | null => {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.length <= NAME_MAX ? name : null;
};
const badName = (ctx: Ctx) => scimError(ctx.requestId, 400, `displayName must be 1 to ${NAME_MAX} characters`, "invalidValue");
const badMembers = (ctx: Ctx) => scimError(ctx.requestId, 400, "members must be a list of { value }", "invalidValue");
/** Undefined when it is not one; null when there is none. */
function readExternalId(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" && value.length <= EXTERNAL_ID_MAX ? value : undefined;
}
const badExternalId = (ctx: Ctx) => scimError(ctx.requestId, 400, `externalId must be at most ${EXTERNAL_ID_MAX} characters`, "invalidValue");
const people = (ids: Iterable<string>) => [...ids].filter((id) => USER_ID_RE.test(id));

// ── Changing ────────────────────────────────────────────────────────────────

async function create(ctx: Ctx, body: ScimBody | null): Promise<ScimReply> {
  if (!body) return badBody(ctx.requestId);
  const name = readName(scimField(body, "displayName"));
  if (!name) return badName(ctx);
  const externalId = readExternalId(scimField(body, "externalId"));
  if (externalId === undefined) return badExternalId(ctx);
  const given = scimField(body, "members");
  const members = given === undefined || given === null ? [] : scimValues(given);
  if (!members) return badMembers(ctx);
  const id = `grp_${crypto.randomUUID().replace(/-/g, "")}`;
  const made = await ctx.repo.create({
    id, orgId: ctx.orgId, name, description: null, scimId: externalId ?? id, actor: ctx.tokenId, at: new Date(),
    record: recordGroupChange(ctx.requestId, ctx.actor, ctx.orgId, { id, name }, "group.created", `Created the group "${name}"`),
    people: { userIds: people(members), record: (subjectIds) => recordPeople(ctx, { id, name }, subjectIds, true) },
  });
  if (!made.ok) return unavailable(ctx.requestId);
  return refused(ctx, made.value) ?? showAgain(ctx, id, 201);
}

function recordPeople(ctx: Ctx, group: { id: string; name: string }, subjectIds: string[], added: boolean): RecordGroupChange {
  const who = subjectIds.length === 1 ? "a person" : `${subjectIds.length} people`;
  return recordGroupChange(
    ctx.requestId, ctx.actor, ctx.orgId, group, added ? "group.member.added" : "group.member.removed",
    added ? `Added ${who} to the group "${group.name}"` : `Removed ${who} from the group "${group.name}"`,
    subjectIds.length === 1 ? { subjectId: subjectIds[0] } : { subjectIds },
  );
}

/** Null when it is done. */
async function changePeople(ctx: Ctx, group: { id: string; name: string }, add: readonly string[], drop: readonly string[]): Promise<ScimReply | null> {
  if (add.length === 0 && drop.length === 0) return null;
  const changed = await ctx.repo.changeMembers({
    groupId: group.id, orgId: ctx.orgId, add: people(add), remove: people(drop), actor: ctx.tokenId, at: new Date(),
    record: (subjectIds, added) => recordPeople(ctx, group, subjectIds, added),
  });
  // What was written before a failure stands, so whoever it touched is checked again either way.
  if (!changed.ok || changed.value.kind === "done") {
    const projects = await ctx.repo.projectsOf(ctx.orgId, group.id);
    await recheckTeamspaces(ctx.env, ctx.requestId, ctx.orgId, projects.ok ? projects.value : [], [group.id]);
  }
  return changed.ok ? refused(ctx, changed.value) : unavailable(ctx.requestId);
}

/** Null when it is done. */
async function changeDetails(ctx: Ctx, group: Group, name: string, scimId: string): Promise<ScimReply | null> {
  let was = group;
  for (let attempt = 1; ; attempt++) {
    if (was.name === name && was.scimId === scimId) return null;
    const changed = await ctx.repo.update({
      id: was.id, orgId: ctx.orgId, was: { name: was.name, description: was.description }, name, description: was.description, scimId, at: new Date(),
      record:
        was.name === name
          ? () => []
          : recordGroupChange(ctx.requestId, ctx.actor, ctx.orgId, { id: was.id, name }, "group.updated", `Renamed the group "${was.name}" to "${name}"`, {
              before: { name: was.name, description: was.description }, after: { name, description: was.description },
            }),
    });
    if (!changed.ok) return unavailable(ctx.requestId);
    if (changed.value.kind !== "stale" || attempt >= TRIES) return refused(ctx, changed.value);
    const now = await ctx.repo.get(ctx.orgId, was.id);
    if (!now.ok) return unavailable(ctx.requestId);
    if (!now.value) return missing(ctx.requestId);
    was = now.value;
  }
}

/** PUT: the group is what the body says. A body without `members` leaves them: a provider that means nobody sends an empty list. */
async function replace(ctx: Ctx, group: Group, body: ScimBody | null): Promise<ScimReply> {
  if (!body) return badBody(ctx.requestId);
  const name = readName(scimField(body, "displayName"));
  if (!name) return badName(ctx);
  const externalId = readExternalId(scimField(body, "externalId"));
  if (externalId === undefined) return badExternalId(ctx);
  const given = scimField(body, "members");
  const wanted = given === undefined || given === null ? null : scimValues(given);
  if (given !== undefined && given !== null && !wanted) return badMembers(ctx);
  const no = await changeDetails(ctx, group, name, externalId ?? group.scimId ?? group.id);
  if (no) return no;
  if (wanted) {
    const now = await ctx.repo.members(ctx.orgId, group.id);
    if (!now.ok) return unavailable(ctx.requestId);
    const keep = new Set(wanted);
    const failed = await changePeople(ctx, { id: group.id, name }, wanted, now.value.map((m) => m.userId).filter((id) => !keep.has(id)));
    if (failed) return failed;
  }
  return showAgain(ctx, group.id);
}

async function patch(ctx: Ctx, group: Group, body: ScimBody | null): Promise<ScimReply> {
  const changes = body ? readScimPatch(body) : null;
  if (!changes) return badBody(ctx.requestId);
  let { name } = group;
  let scimId = group.scimId ?? group.id;
  const current = await ctx.repo.members(ctx.orgId, group.id);
  if (!current.ok) return unavailable(ctx.requestId);
  const before = new Set(current.value.map((m) => m.userId));
  // Worked out whole before anything is written: a later operation may undo an earlier one.
  let after = new Set(before);
  for (const { op, path, value, only } of changes) {
    if (path === "displayname") {
      const next = op === "remove" ? null : readName(value);
      if (!next) return badName(ctx);
      name = next;
    } else if (path === "externalid") {
      const next = op === "remove" ? null : readExternalId(value);
      if (next === undefined) return badExternalId(ctx);
      scimId = next ?? group.id;
    } else if (path === "members") {
      if (op === "remove") {
        if (only !== null) after.delete(only);
        else if (value === undefined || value === null) after = new Set();
        else {
          const gone = scimValues(value);
          if (!gone) return badMembers(ctx);
          for (const id of gone) after.delete(id);
        }
        continue;
      }
      const ids = scimValues(value);
      if (!ids) return badMembers(ctx);
      after = op === "replace" ? new Set(ids) : new Set([...after, ...ids]);
    } else if (path === "id") {
      if (value !== group.id) return scimError(ctx.requestId, 400, "id can't be changed", "mutability");
    }
    // Anything else is an attribute Keeper does not keep.
  }
  const no =
    (await changeDetails(ctx, group, name, scimId)) ??
    (await changePeople(ctx, { id: group.id, name }, [...after].filter((id) => !before.has(id)), [...before].filter((id) => !after.has(id))));
  return no ?? showAgain(ctx, group.id);
}

async function remove(ctx: Ctx, group: Group): Promise<ScimReply> {
  const projects = await ctx.repo.projectsOf(ctx.orgId, group.id);
  if (!projects.ok) return unavailable(ctx.requestId);
  const removed = await ctx.repo.remove({
    id: group.id, orgId: ctx.orgId, at: new Date(), projects: projects.value,
    recordProject: (projectId) => {
      const event = changeEvent(ctx.requestId, ctx.actor, ctx.orgId, asUuid(projectId), {
        type: "teamspace.member.removed",
        payload: { groupId: group.id, reason: "group_deleted" },
        description: `The group "${group.name}" was deleted, and left the teamspace with it`,
      });
      return (only) => eventWithAuditStatements(event, only(EVENT_PARAMS + 1));
    },
    record: recordGroupChange(ctx.requestId, ctx.actor, ctx.orgId, group, "group.deleted", `Deleted the group "${group.name}"`, { memberCount: group.memberCount }),
  });
  if (!removed.ok) return unavailable(ctx.requestId);
  const no = refused(ctx, removed.value);
  if (no) return no;
  await recheckTeamspaces(ctx.env, ctx.requestId, ctx.orgId, projects.value, [group.id]);
  return scimReply(null, ctx.requestId, 204);
}
