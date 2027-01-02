// keeper-knowledge KE-1 (design §1): a member's People, Companies and Tasks.
//
//   GET    /knowledge             where they are, and which columns Keeper fills
//   POST   /knowledge             { roles? }   makes them, or turns them back on
//   PUT    /knowledge/{role}      { databaseId, columns?, allowShared? }   uses a database the member has
//   DELETE /knowledge/{role}      Keeper stops filling it; the database stays
//   POST   /knowledge/fill        one meeting's people, from meetings-worker only (KE-2)
//   POST   /knowledge/tasks       one meeting's action items, likewise (KE-4)
//   POST   /knowledge/brief       what is known of an invite's people, likewise (KE-6)
//
//   PUT    /knowledge/about       { use }   the member's page about themselves (KE-8)
//   POST   /knowledge/about-text  what it says, when they let Keeper read it; from meetings-worker only
//   GET    /knowledge/find        people and companies by name; for agents too, within their connection
//
// With `?teamspace=prj_…` they are a teamspace's (KE-4: its Tasks), for the
// people who can edit there. Without it they are the caller's own: no one else's can be named here, by an owner of
// the workspace either, and an agent or an API key has none.
//
// Making them: the ids of the pages and of their columns are written first
// (kp_role_databases), then each page with all that is in it in one batch. So
// a set-up that stopped goes on where it was, and two at once make one set.

import {
  ABOUT_ME_MAX,
  BRIEF_EARLIER_MAX,
  KNOWLEDGE_COLUMNS,
  KNOWLEDGE_ERROR_CODES,
  KNOWLEDGE_ROLES,
  fitsColumn,
  matchColumns,
  missingRequired,
  type AboutMeTextResponse,
  type BriefSourcesRequest,
  type FillKnowledgeRequest,
  type FillTasksRequest,
  type KnowledgeColumn,
  type KnowledgeRole,
  type TodosRequest,
  type TodoToMove,
} from "@saas/contracts/knowledge";
import { MEETING_CALENDAR_ATTENDEES_MAX } from "@saas/contracts/calendar";
import type { PropertyConfig, PropertyType, ViewConfig, ViewType } from "@saas/contracts/databases";
import type { PageBlockInput } from "@saas/contracts/pages";
import { seedBlockIdForPage } from "@saas/blocks/seed";
import { executeBatch, type SqlExecutor, type SqlStatement } from "@saas/db/d1";
import {
  addColumnsStatement,
  createDatabasesRepository,
  createDatabaseStatements,
  createKnowledgeRepository,
  insertPropertyStatement,
  useDatabaseStatement,
  type DbProperty,
  type NewProperty,
  type NewView,
} from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { restrictStatements, type PagesRepository } from "@saas/db/pages";
import { accessTo, atLeast, sectionAccess, workspaceAccess } from "../access.js";
import { denied, requireBindings, type PageRouteEnv } from "../authz.js";
import { stableUuid } from "../automations/run.js";
import { seedDoc } from "../doc/merge.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { newOptionId, pagePublicId, parsePagePublicId, parsePropertyPublicId, parseTeamspacePublicId, propertyPublicId, teamspacePublicId } from "../ids.js";
import { briefSources } from "../knowledge/brief.js";
import { fillMeeting } from "../knowledge/fill.js";
import { remember } from "../knowledge/remember.js";
import { fillTasks } from "../knowledge/tasks.js";
import { MOVE_MAX, todos } from "../knowledge/todos.js";
import { ABOUT, asMatchable, HOME, isShared, liveDatabases, presentKnowledge, readKnowledge, type Knowledge, type RoleNow } from "../knowledge/roles.js";
import { keyAfter } from "../positions.js";
import { appendToPage } from "./doc.js";
import { otherDatabase, relationOf } from "./relations.js";
import { handleGetContent } from "./doc.js";
import { appendPageEvent, POSITION_ATTEMPTS, readJsonBody, readSmallJsonObject, unavailable, withDatabase, type RouteContext } from "./shared.js";
import { notAPerson } from "./sharing.js";

const TITLES: Readonly<Record<KnowledgeRole, { title: string; icon: string }>> = {
  people: { title: "People", icon: "👤" },
  companies: { title: "Companies", icon: "🏢" },
  tasks: { title: "Tasks", icon: "✅" },
};

interface Around {
  ctx: RouteContext;
  bindings: PageRouteEnv;
  repo: PagesRepository;
  executor: SqlExecutor;
  canSetUp: boolean;
  /** Whose: the member's public id, or the teamspace's. */
  owner: string;
  teamspaceId: Uuid | null;
}

/** What a teamspace gets when the request does not say: its People and Companies come with the first one shared (KE-7). */
const TEAMSPACE_DEFAULT: readonly KnowledgeRole[] = ["tasks"];

/** A member of the workspace, in person; anyone else finds nothing. */
async function asMember(ctx: RouteContext, run: (around: Around) => Promise<Response>): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (notAPerson(actor) || !(await workspaceAccess(bindings, actor, orgId, requestId)).member) return denied(requestId);
  const named = new URL(ctx.request.url).searchParams.get("teamspace");
  const teamspaceId = named === null ? null : parseTeamspacePublicId(named);
  if (named !== null && !teamspaceId) return denied(requestId);
  const section = await sectionAccess(bindings, actor, orgId, teamspaceId, requestId);
  if (teamspaceId && !atLeast(section.level, "view")) return denied(requestId);
  const canSetUp = atLeast(section.level, "edit") && !section.teamspace?.archivedAt;
  const owner = teamspaceId ? teamspacePublicId(teamspaceId) : actor.subjectId;
  return withDatabase(bindings.db, requestId, (repo, executor) => run({ ctx, bindings, repo, executor, canSetUp, owner, teamspaceId }));
}

const read = ({ ctx, bindings, executor, owner }: Around) => readKnowledge(executor, bindings, ctx.actor, ctx.orgId, ctx.requestId, owner);

async function answer(around: Around): Promise<Response> {
  const { ctx, executor, canSetUp, owner } = around;
  return successResponse(await presentKnowledge(executor, ctx.orgId, owner, await read(around), canSetUp), ctx.requestId);
}

export function handleGetKnowledge(ctx: RouteContext): Promise<Response> {
  return asMember(ctx, answer);
}

// ── The columns that link two of the databases ───────────────

interface Link {
  forward: { role: KnowledgeRole; key: string };
  reverse: { role: KnowledgeRole; key: string } | null;
  target: KnowledgeRole;
}

const LINKS: readonly Link[] = [
  { forward: { role: "people", key: "company" }, reverse: { role: "companies", key: "people" }, target: "companies" },
  { forward: { role: "tasks", key: "company" }, reverse: { role: "companies", key: "tasks" }, target: "companies" },
  { forward: { role: "tasks", key: "person" }, reverse: null, target: "people" },
];

const columnOf = (role: KnowledgeRole, key: string): KnowledgeColumn => KNOWLEDGE_COLUMNS[role].find((c) => c.key === key)!;

/**
 * The id of a linking column, the same however often it is asked for: said by
 * the two databases, so both ends know each other before either is made.
 */
const linkColumnId = (link: Link, end: "forward" | "reverse", sourceId: string, targetId: string) => stableUuid(`knowledge:${link.forward.key}:${end}:${sourceId}:${targetId}`);

interface LinkColumn {
  role: KnowledgeRole;
  key: string;
  id: string;
  config: PropertyConfig;
}

/** Both ends of the link between two databases, or its one. */
async function linkColumns(link: Link, sourceId: string, targetId: string): Promise<LinkColumn[]> {
  const forward = await linkColumnId(link, "forward", sourceId, targetId);
  const reverse = link.reverse ? await linkColumnId(link, "reverse", sourceId, targetId) : null;
  return [
    { ...link.forward, id: forward, config: { targetDatabaseId: pagePublicId(targetId), reversePropertyId: reverse ? propertyPublicId(reverse) : null, side: "forward", limit: "one" } },
    ...(link.reverse && reverse
      ? [{ ...link.reverse, id: reverse, config: { targetDatabaseId: pagePublicId(sourceId), reversePropertyId: propertyPublicId(forward), side: "reverse" as const, limit: "many" as const } }]
      : []),
  ];
}

function freeName(wanted: string, taken: readonly DbProperty[]): string {
  const names = new Set(taken.map((p) => p.name.toLowerCase()));
  let name = wanted;
  for (let n = 2; names.has(name.toLowerCase()); n += 1) name = `${wanted} ${n}`;
  return name;
}

/** The statements that add a linking column to a database that is there, and note it. None when it has it. */
function addLinkColumn(around: Around, now: RoleNow, column: LinkColumn, at: Date): SqlStatement[] {
  const { orgId } = around.ctx;
  const note = addColumnsStatement(orgId, around.owner, now.role, now.row.pageId, { [column.key]: column.id }, at);
  if (now.properties.some((p) => p.id === column.id)) return [note];
  const property: NewProperty = {
    id: column.id,
    name: freeName(columnOf(now.role, column.key).name, now.properties),
    type: "relation",
    config: column.config,
    position: keyAfter(now.properties.at(-1)?.position ?? null),
  };
  // One batch may add two.
  now.properties.push({ ...property, orgId, databaseId: now.row.pageId, createdAt: at, updatedAt: at });
  return [
    insertPropertyStatement(orgId, now.row.pageId, property, at.toISOString()),
    {
      // Views that say what they show would leave it out.
      text: `UPDATE kp_db_views SET config = json_insert(config, '$.visible[#]', $3) WHERE org_id = $1 AND database_id = $2 AND json_type(config, '$.visible') = 'array'`,
      params: [orgId, now.row.pageId, propertyPublicId(column.id)],
    },
    note,
  ];
}

// ── What a new database starts with ──────────────────────────

function startingConfig(type: PropertyType): PropertyConfig {
  if (type !== "status") return {};
  return {
    options: [
      { id: newOptionId(), name: "Not started", color: "gray", group: "To-do" },
      { id: newOptionId(), name: "In progress", color: "blue", group: "In progress" },
      { id: newOptionId(), name: "Done", color: "green", group: "Complete" },
    ],
  };
}

function startingViews(role: KnowledgeRole, properties: readonly NewProperty[], columns: Readonly<Record<string, string>>): NewView[] {
  const id = (key: string) => propertyPublicId(columns[key]!);
  const visible = ["title", ...properties.map((p) => propertyPublicId(p.id))];
  const views: Array<[name: string, type: ViewType, config: ViewConfig]> =
    role === "tasks"
      ? [
          ["Open", "table", { visible, filter: { and: [{ property: id("status"), op: "is_not", value: properties.find((p) => p.type === "status")!.config.options!.at(-1)!.id }] }, sorts: [{ property: id("due"), direction: "asc" }] }],
          ["Board", "board", { visible, groupBy: id("status") }],
          ["Calendar", "calendar", { visible, dateProperty: id("due") }],
          ["All", "table", { visible }],
        ]
      : [
          ["Table", "table", { visible }],
          ["Recently met", "list", { visible, sorts: [{ property: id("lastMet"), direction: "desc" }] }],
        ];
  let position: string | null = null;
  return views.map(([name, type, config]) => ({ id: crypto.randomUUID(), name, type, config, position: (position = keyAfter(position)) }));
}

// ── POST /knowledge ──────────────────────────────────────────

/** Thrown to answer 503: nothing is lost, and the same request again goes on from here. */
class NotNow extends Error {}

/** The page with its first contents in one batch, restricted to the member if asked. False when it was there already. */
async function makePage(
  { ctx, repo, executor, teamspaceId }: Around,
  input: { id: string; parentId: Uuid | null; kind: "page" | "database"; title: string; icon: string; restrict: boolean; with: SqlStatement[] },
): Promise<boolean> {
  const { orgId, actor } = ctx;
  const id = input.id as Uuid;
  for (let attempt = 0; attempt < POSITION_ATTEMPTS; attempt += 1) {
    const last = await repo.lastChildPosition(orgId, input.parentId, input.parentId ? null : teamspaceId);
    if (!last.ok) throw new NotNow();
    const at = new Date();
    const made = await repo.createPage({
      id,
      orgId,
      parentId: input.parentId,
      teamspaceId: input.parentId ? null : teamspaceId,
      kind: input.kind,
      title: input.title,
      icon: input.icon,
      position: keyAfter(last.value),
      actor: actor.subjectId,
      createdAt: at,
      // In the page's own batch: it is never there for others to see.
      with: [...(input.restrict ? restrictStatements({ orgId, pageId: id, actor: actor.subjectId, grantId: crypto.randomUUID(), at }) : []), ...input.with],
    });
    if (made.ok) {
      await seedDoc(executor, { orgId, pageId: id, actor: { subjectId: actor.subjectId, subjectType: actor.subjectType } }, { repo }).catch(() => null);
      await appendPageEvent(executor, ctx, "page.created", made.value, `Created ${input.title}`, { parentId: input.parentId ? pagePublicId(input.parentId) : null });
      return true;
    }
    if (made.error.kind === "conflict" && made.error.entity === "page") return false;
    if (!(made.error.kind === "conflict" && made.error.entity === "position")) throw new NotNow();
  }
  throw new NotNow();
}

/** Every role in `wanted` gets a database of the member's own, or the one it has turned back on. */
async function setUp(around: Around, wanted: readonly KnowledgeRole[]): Promise<void> {
  const { ctx, bindings, executor } = around;
  const { orgId } = ctx;
  const { owner, teamspaceId } = around;
  const table = createKnowledgeRepository(executor);
  const before = await read(around);
  const at = new Date();
  for (const role of wanted) if (before.roles[role]?.live && !before.roles[role].row.on) await table.setOn(orgId, owner, role, true, at);
  // A teamspace's that this member may not open is still everyone else's: it is not replaced.
  const closed = (now: RoleNow | undefined) => teamspaceId !== null && Boolean(now?.page && !now.live && !now.page.trashedAt);
  const making = wanted.filter((role) => !before.roles[role]?.live && !closed(before.roles[role]));
  if (making.length === 0) return;

  // A page that was never made keeps the id it was given; one that is in the
  // trash, or no longer the member's to edit, is left there and gets another.
  const claims: Parameters<typeof table.claim>[2][number][] = [];
  const home = before.home;
  // A teamspace is a place already: its databases stand in it, open to its people.
  if (!teamspaceId && (!home || (home.page && !home.live))) claims.push({ role: HOME, pageId: crypto.randomUUID(), columns: {}, ...(home ? { replaces: home.row.pageId } : {}) });
  for (const role of making) {
    const now = before.roles[role];
    // One deleted for good left its database behind: that id is used up, and it gets another.
    const usedUp = now && !now.page && (await table.isUsedUp(orgId, now.row.pageId));
    if (now && !now.page && !usedUp) {
      if (!now.row.on) await table.setOn(orgId, owner, role, true, at);
      continue;
    }
    const columns = Object.fromEntries(KNOWLEDGE_COLUMNS[role].filter((c) => !c.relatesTo).map((c) => [c.key, crypto.randomUUID() as string]));
    claims.push({ role, pageId: crypto.randomUUID(), columns, ...(now ? { replaces: now.row.pageId } : {}) });
  }
  await table.claim(orgId, owner, claims, at);

  let knowledge = await read(around);
  const homeId = teamspaceId ? null : (knowledge.home!.row.pageId as Uuid);
  const madeHome = homeId !== null && !knowledge.home!.page && (await makePage(around, { id: homeId, parentId: null, kind: "page", title: "Knowledge", icon: "📇", restrict: true, with: [] }));
  // The member may have shared the page since: what is new is still only theirs.
  const restrict = homeId !== null && (await isShared(executor, orgId, homeId, owner));
  const made: RoleNow[] = [];
  for (const role of making) {
    const now = knowledge.roles[role]!;
    if (!now.page && (await makeDatabase(around, knowledge, now, making, homeId, restrict))) made.push(now);
    knowledge = await read(around);
  }
  if (!homeId || !madeHome || made.length === 0) return;
  const blocks: PageBlockInput[] = [
    { type: "paragraph", content: [{ type: "text", text: "The people and companies you meet, and what you said you would do. Only you can open this page, and everything on it is yours to rename, change, share or delete.", styles: {} }] },
    ...made.map((r) => ({ type: "paragraph", content: [{ type: "pageLink", props: { pageId: pagePublicId(r.row.pageId) } }] })),
  ];
  // A page without its words is still the page.
  await appendToPage(ctx, bindings, around.repo, executor, { pageId: homeId, blocks, replaceBlockIds: [seedBlockIdForPage(pagePublicId(homeId))] }).catch(() => null);
}

async function makeDatabase(around: Around, knowledge: Knowledge, now: RoleNow, making: readonly KnowledgeRole[], homeId: Uuid | null, restrict: boolean): Promise<boolean> {
  const { orgId } = around.ctx;
  const at = new Date();
  const { role } = now;
  const id = now.row.pageId;
  // The columns that link it to the databases there, on both ends, and to those
  // about to be: their ids are known.
  const links = new Map<string, LinkColumn>();
  const beside: SqlStatement[] = [];
  for (const link of LINKS) {
    const source = link.forward.role === role ? now : knowledge.roles[link.forward.role];
    const target = link.target === role ? now : knowledge.roles[link.target];
    if (!source || !target || (source !== now && target !== now)) continue;
    const other = source === now ? target : source;
    if (!other.live && !making.includes(other.role)) continue;
    for (const column of await linkColumns(link, source.row.pageId, target.row.pageId)) {
      if (column.role === role) links.set(column.key, column);
      else if (other.live) beside.push(...addLinkColumn(around, other, column, at));
    }
  }
  let position: string | null = null;
  const properties: NewProperty[] = [];
  const columns: Record<string, string> = { ...now.row.columns };
  for (const c of KNOWLEDGE_COLUMNS[role]) {
    const link = links.get(c.key);
    if (c.relatesTo && !link) continue;
    columns[c.key] = link?.id ?? columns[c.key] ?? crypto.randomUUID();
    properties.push({ id: columns[c.key]!, name: c.name, type: c.type, config: link?.config ?? startingConfig(c.type), position: (position = keyAfter(position)) });
  }
  const { title, icon } = TITLES[role];
  return makePage(around, {
    id,
    parentId: homeId,
    kind: "database",
    title,
    icon,
    restrict,
    with: [
      ...createDatabaseStatements(orgId, id, { inline: false, properties, views: startingViews(role, properties, columns), now: at }),
      addColumnsStatement(orgId, around.owner, role, id, columns, at),
      ...beside,
    ],
  });
}

export async function handleSetUpKnowledge(ctx: RouteContext): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const roles = body.roles ?? (new URL(ctx.request.url).searchParams.has("teamspace") ? TEAMSPACE_DEFAULT : KNOWLEDGE_ROLES);
  if (!Array.isArray(roles) || roles.length === 0 || !roles.every((r) => KNOWLEDGE_ROLES.includes(r as KnowledgeRole))) {
    return validationError(ctx.requestId, { roles: [`Must be some of ${KNOWLEDGE_ROLES.join(", ")}`] });
  }
  return asMember(ctx, async (around) => {
    if (!around.canSetUp) return errorResponse("forbidden", "Your role here cannot create pages", 403, ctx.requestId);
    await setUp(around, KNOWLEDGE_ROLES.filter((r) => roles.includes(r)));
    return answer(around);
  });
}

/** Makes the People and Companies of a teamspace the caller can edit in, for the first person shared there (KE-7). */
export function setUpTeamspacePeople(ctx: RouteContext, bindings: PageRouteEnv, repo: PagesRepository, executor: SqlExecutor, teamspaceId: Uuid): Promise<void> {
  return setUp({ ctx, bindings, repo, executor, canSetUp: true, owner: teamspacePublicId(teamspaceId), teamspaceId }, ["people", "companies"]);
}

// ── PUT and DELETE /knowledge/{role} ─────────────────────────

export function knowledgeRole(raw: string): KnowledgeRole | null {
  return KNOWLEDGE_ROLES.includes(raw as KnowledgeRole) ? (raw as KnowledgeRole) : null;
}

/**
 * The other role's column at the far end of the relation the member's own
 * database already has with it.
 */
function farEnd(property: DbProperty): string | null {
  const r = relationOf(property);
  if (!r) return null;
  return r.side === "forward" ? r.relation.reverseId : r.relation.forwardId;
}

export async function handleUseDatabase(ctx: RouteContext, role: KnowledgeRole): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const databaseId = typeof body.databaseId === "string" ? parsePagePublicId(body.databaseId) : null;
  if (!databaseId) return validationError(requestId, { databaseId: ["Must be a database id"] });
  const given = body.columns;
  if (given !== undefined && (!given || typeof given !== "object" || Array.isArray(given) || !Object.values(given).every((v) => typeof v === "string" && parsePropertyPublicId(v)))) {
    return validationError(requestId, { columns: ["Must name a property id for each column"] });
  }

  return asMember(ctx, async (around) => {
    const { bindings, repo, executor, owner, teamspaceId } = around;
    if (teamspaceId && !around.canSetUp) return denied(requestId);
    if (!atLeast(await accessTo(bindings, actor, orgId, databaseId, requestId), "edit")) return denied(requestId);
    const page = await repo.getPage(orgId, databaseId);
    if (!page.ok && page.error.kind !== "not_found") return unavailable(requestId);
    if (!page.ok || page.value.kind !== "database" || page.value.trashedAt) return denied(requestId);
    // A teamspace's is one of its own: others could not open what its people are told is there.
    if (teamspaceId && page.value.teamspaceId !== teamspaceId) return validationError(requestId, { databaseId: ["Must be a database in the teamspace"] });
    const knowledge = await read(around);
    if (Object.values(knowledge.roles).some((r) => r.role !== role && r.live && r.row.pageId === databaseId)) {
      return validationError(requestId, { databaseId: ["Is already used for something else here"] });
    }
    const listed = await createDatabasesRepository(executor).listProperties(orgId, databaseId);
    if (!listed.ok) return unavailable(requestId);

    // Columns: as the member says, or as their names and types say.
    const databases = liveDatabases(knowledge);
    const properties = listed.value.map(asMatchable);
    const columns = given === undefined ? matchColumns(role, properties, databases) : (given as Record<string, string>);
    const wrong: string[] = [];
    for (const [key, propertyId] of Object.entries(columns)) {
      const column = KNOWLEDGE_COLUMNS[role].find((c) => c.key === key);
      const property = properties.find((p) => p.id === propertyId);
      if (!column) wrong.push(`${key.slice(0, 40)} is not a column Keeper uses here`);
      else if (!property || !fitsColumn(column, property, databases)) wrong.push(`${column.name} must be a ${column.accepts.join(" or ")} column of this database`);
    }
    if (new Set(Object.values(columns)).size < Object.keys(columns).length) wrong.push("One column cannot be used twice");
    for (const name of missingRequired(role, columns)) wrong.push(`${name} is needed, or Keeper cannot tell two rows apart`);
    if (wrong.length > 0) return validationError(requestId, { columns: wrong });
    if (!teamspaceId && body.allowShared !== true && (await isShared(executor, orgId, databaseId, actor.subjectId))) {
      return errorResponse(KNOWLEDGE_ERROR_CODES.SHARED, `Other people can open this database, and would see what Keeper adds from your meetings${role === "tasks" ? ", and every to-do you have or add on Home" : ""}`, 409, requestId);
    }

    // What links it to the member's other databases, where it has nothing yet.
    const at = new Date();
    const stored: Record<string, string> = Object.fromEntries(Object.entries(columns).map(([key, v]) => [key, parsePropertyPublicId(v)!]));
    const now: RoleNow = { role, row: { role, pageId: databaseId, columns: stored, on: true, sharedOk: body.allowShared === true, since: at.toISOString() }, page: page.value, live: true, properties: [...listed.value], columns: new Map() };
    const statements: SqlStatement[] = [useDatabaseStatement(orgId, owner, role, databaseId, stored, body.allowShared === true, at)];
    for (const link of LINKS) {
      const source = link.forward.role === role ? now : knowledge.roles[link.forward.role];
      const target = link.target === role ? now : knowledge.roles[link.target];
      if (!source?.live || !target?.live || (source !== now && target !== now)) continue;
      const ownEnd = source === now ? link.forward : link.reverse;
      const other = source === now ? target : source;
      const otherEnd = source === now ? link.reverse : link.forward;
      const own = ownEnd ? now.properties.find((p) => p.id === stored[ownEnd.key]) : undefined;
      if (own) {
        // It has a relation to it: the other end of that one is the other database's column.
        const far = farEnd(own);
        if (otherEnd && far && otherDatabase(relationOf(own)!) === other.row.pageId) statements.push(addColumnsStatement(orgId, owner, other.role, other.row.pageId, { [otherEnd.key]: far }, at));
        continue;
      }
      for (const column of await linkColumns(link, source.row.pageId, target.row.pageId)) statements.push(...addLinkColumn(around, column.role === role ? now : other, column, at));
    }
    await executeBatch(executor, statements);
    return answer(around);
  });
}

export function handleStopKnowledge(ctx: RouteContext, role: KnowledgeRole): Promise<Response> {
  return asMember(ctx, async (around) => {
    if (around.teamspaceId && !around.canSetUp) return denied(ctx.requestId);
    if (!(await createKnowledgeRepository(around.executor).setOn(ctx.orgId, around.owner, role, false, new Date()))) return denied(ctx.requestId);
    return answer(around);
  });
}

// ── POST /knowledge/fill (KE-2) ──────────────────────────────

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function readFill(body: Record<string, unknown>): FillKnowledgeRequest | null {
  const { meetingPageId, endedAt, day, attendees, ownAddress, past } = body;
  if (typeof meetingPageId !== "string" || typeof endedAt !== "string" || Number.isNaN(Date.parse(endedAt))) return null;
  if (typeof day !== "string" || !DAY_RE.test(day) || !Array.isArray(attendees)) return null;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    meetingPageId,
    endedAt: new Date(endedAt).toISOString(),
    day,
    attendees: attendees.map((a: { name?: unknown; email?: unknown } | null) => ({ name: text(a?.name), email: text(a?.email) })),
    ...(typeof ownAddress === "string" ? { ownAddress } : {}),
    ...(past === true ? { past } : {}),
  };
}

/** Only meetings-worker asks, over its binding: the edge has no such route and forwards no such header. */
const fromMeetings = ({ request }: RouteContext) => request.headers.get("x-internal-caller") === "meetings-worker" && new URL(request.url).hostname === "pages.internal";

export async function handleFillKnowledge(ctx: RouteContext): Promise<Response> {
  const { requestId } = ctx;
  if (!fromMeetings(ctx)) return denied(requestId);
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const fill = readFill(body);
  const meetingId = fill && parsePagePublicId(fill.meetingPageId);
  if (!fill || !meetingId) return validationError(requestId, { body: ["Is not a meeting to fill from"] });
  return asMember(ctx, async ({ bindings, repo, executor }) => successResponse(await fillMeeting(ctx, bindings, repo, executor, meetingId, fill), requestId));
}

// ── POST /knowledge/tasks (KE-4) ─────────────────────────────

const ITEMS_MAX = 100;

function readTasks(body: Record<string, unknown>): FillTasksRequest | null {
  const { meetingPageId, items, add } = body;
  if (typeof meetingPageId !== "string" || !Array.isArray(items) || items.length > ITEMS_MAX) return null;
  if (add !== "mine" && add !== "none" && !(Array.isArray(add) && add.every((i) => Number.isInteger(i)))) return null;
  const read: FillTasksRequest["items"] = [];
  for (const raw of items as Array<Record<string, unknown> | null>) {
    if (!raw || typeof raw.owner !== "string" || typeof raw.task !== "string" || !raw.task.trim() || raw.task.length > 1000) return null;
    read.push({
      owner: raw.owner.slice(0, 200),
      task: raw.task.trim(),
      mine: raw.mine === true,
      ms: typeof raw.ms === "number" && Number.isFinite(raw.ms) ? raw.ms : null,
      due: typeof raw.due === "string" && DAY_RE.test(raw.due) && !Number.isNaN(Date.parse(raw.due)) ? raw.due : null,
    });
  }
  return { meetingPageId, items: read, add: add as FillTasksRequest["add"] };
}

/** A meeting's action items, as tasks; from meetings-worker only. */
export async function handleFillTasks(ctx: RouteContext): Promise<Response> {
  const { requestId } = ctx;
  if (!fromMeetings(ctx)) return denied(requestId);
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const tasks = readTasks(body);
  const meetingId = tasks && parsePagePublicId(tasks.meetingPageId);
  if (!tasks || !meetingId) return validationError(requestId, { body: ["Are not action items"] });
  return asMember(ctx, async ({ bindings, repo, executor }) => {
    const filled = await fillTasks(ctx, bindings, repo, executor, meetingId, tasks);
    return filled ? successResponse(filled, requestId) : denied(requestId);
  });
}

// ── POST /knowledge/todos (KE-5) ─────────────────────────────

const TODO_BODY_MAX = 128 * 1024;
const TODO_TEXT_MAX = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function readTodos(body: Record<string, unknown>): TodosRequest | null {
  const isId = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
  const isDay = (v: unknown): v is string => typeof v === "string" && DAY_RE.test(v) && !Number.isNaN(Date.parse(v));
  const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
  const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= TODO_TEXT_MAX;
  switch (body.do) {
    case "list":
      return isDay(body.day) && isTime(body.doneSince) ? { do: "list", day: body.day, doneSince: new Date(body.doneSince).toISOString(), all: body.all === true } : null;
    case "add":
      return isText(body.text) && isDay(body.dueDay) ? { do: "add", text: body.text, dueDay: body.dueDay } : null;
    case "change": {
      const { id, text, dueDay, done } = body;
      if (!isId(id) || (text !== undefined && !isText(text)) || (dueDay !== undefined && !isDay(dueDay)) || (done !== undefined && typeof done !== "boolean")) return null;
      return { do: "change", id, ...(text !== undefined ? { text } : {}), ...(dueDay !== undefined ? { dueDay } : {}), ...(done !== undefined ? { done } : {}) };
    }
    case "remove":
      return isId(body.id) ? { do: "remove", id: body.id } : null;
    case "move": {
      if (!Array.isArray(body.todos) || body.todos.length === 0 || body.todos.length > MOVE_MAX) return null;
      const read: TodoToMove[] = [];
      for (const t of body.todos as Array<Record<string, unknown> | null>) {
        // One that cannot be a task stays where it is, and does not hold up the others.
        if (t && isId(t.id) && !isText(t.text)) continue;
        if (!t || !isId(t.id) || !isText(t.text) || !isDay(t.dueDay) || !isTime(t.createdAt) || !isTime(t.updatedAt)) return null;
        if (!(t.doneAt === null || isTime(t.doneAt)) || !(t.sourcePageId === null || isId(t.sourcePageId))) return null;
        read.push({ id: t.id, text: t.text, dueDay: t.dueDay, doneAt: t.doneAt, createdAt: t.createdAt, updatedAt: t.updatedAt, sourcePageId: t.sourcePageId, sourceMs: typeof t.sourceMs === "number" && Number.isFinite(t.sourceMs) ? t.sourceMs : null });
      }
      return { do: "move", todos: read };
    }
    default:
      return null;
  }
}

/** The member's to-dos that are tasks; from meetings-worker only. */
export async function handleTodos(ctx: RouteContext): Promise<Response> {
  const { requestId } = ctx;
  if (!fromMeetings(ctx)) return denied(requestId);
  const body = await readJsonBody(ctx.request, TODO_BODY_MAX);
  const request = body.ok ? readTodos(body.value) : null;
  if (!request) return validationError(requestId, { body: ["Is not something to do with to-dos"] });
  return asMember(ctx, async ({ bindings, repo, executor }) => successResponse(await todos({ ctx, bindings, repo, executor }, request), requestId));
}

const BRIEF_PAGES_MAX = 3;

function readBrief(body: Record<string, unknown>): BriefSourcesRequest | null {
  const { attendees, ownAddress, before, exceptPageId, ask, pages, earlier, topics } = body;
  if (!Array.isArray(attendees) || attendees.length > MEETING_CALENDAR_ATTENDEES_MAX) return null;
  if (typeof before !== "string" || Number.isNaN(Date.parse(before))) return null;
  if (pages !== undefined && !(Array.isArray(pages) && pages.length <= BRIEF_PAGES_MAX && pages.every((p) => typeof p === "string"))) return null;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const isEarlier = (e: { pageId?: unknown; at?: unknown } | null) => typeof e?.pageId === "string" && typeof e.at === "string" && !Number.isNaN(Date.parse(e.at));
  if (earlier !== undefined && !(Array.isArray(earlier) && earlier.length <= BRIEF_EARLIER_MAX && earlier.every(isEarlier))) return null;
  return {
    attendees: attendees.map((a: { name?: unknown; email?: unknown } | null) => ({ name: text(a?.name), email: text(a?.email) })),
    before: new Date(before).toISOString(),
    ...(typeof ownAddress === "string" ? { ownAddress } : {}),
    ...(typeof exceptPageId === "string" ? { exceptPageId } : {}),
    ...(ask === true ? { ask } : {}),
    ...(pages ? { pages: pages as string[] } : {}),
    ...(earlier ? { earlier: (earlier as Array<{ pageId: string; at: string; recorded?: unknown }>).map((e) => ({ pageId: e.pageId, at: new Date(e.at).toISOString(), recorded: e.recorded === true })) } : {}),
    ...(Array.isArray(topics) ? { topics: topics.filter((t): t is string => typeof t === "string" && t.length <= 320) } : {}),
  };
}

export async function handleBriefSources(ctx: RouteContext): Promise<Response> {
  const { requestId } = ctx;
  if (!fromMeetings(ctx)) return denied(requestId);
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const brief = readBrief(body);
  if (!brief) return validationError(requestId, { body: ["Is not an invite"] });
  return asMember(ctx, async ({ bindings, repo, executor }) => {
    const known = await briefSources(ctx, bindings, repo, executor, brief);
    return successResponse(brief.earlier ? await remember(ctx, bindings, repo, executor, brief, known) : known, requestId);
  });
}

// ── About me (KE-8) ──────────────────────────────────────────

export async function handleAboutMe(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  if (typeof body.use !== "boolean") return validationError(requestId, { use: ["Must be true or false"] });
  const use = body.use;
  return asMember(ctx, async (around) => {
    if (around.teamspaceId) return denied(requestId);
    const table = createKnowledgeRepository(around.executor);
    let now = await read(around);
    // Stopping needs nothing but the wish, also from someone who may no longer edit.
    if (!use && now.about?.page && !now.about.live) {
      await table.setOn(orgId, actor.subjectId, ABOUT, false, new Date());
      if (!around.canSetUp) return answer(around);
    }
    if (!now.about?.live) {
      if (!around.canSetUp) return errorResponse("forbidden", "Your role here cannot create pages", 403, requestId);
      const claims: Parameters<typeof table.claim>[2][number][] = [];
      const again = (was: typeof now.about) => !was || (was.page !== null && !was.live);
      const claim = (role: string, was: typeof now.about) => claims.push({ role, pageId: crypto.randomUUID(), columns: {}, ...(was ? { replaces: was.row.pageId } : {}) });
      if (again(now.home)) claim(HOME, now.home);
      if (again(now.about)) claim(ABOUT, now.about);
      const at = new Date();
      await table.claim(orgId, actor.subjectId, claims, at);
      // Off until they say otherwise, before there is anything to read.
      await table.setOn(orgId, actor.subjectId, ABOUT, false, at);
      now = await read(around);
      const homeId = now.home!.row.pageId as Uuid;
      if (!now.home!.page) await makePage(around, { id: homeId, parentId: null, kind: "page", title: "Knowledge", icon: "📇", restrict: true, with: [] });
      // Only theirs, also when they share the page it stands in, before or after.
      if (!now.about!.page) await makePage(around, { id: now.about!.row.pageId, parentId: homeId, kind: "page", title: "About me", icon: "🙂", restrict: true, with: [] });
    }
    await table.setOn(orgId, actor.subjectId, ABOUT, use, new Date());
    return answer(around);
  });
}

export async function handleAboutMeText(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  if (!fromMeetings(ctx)) return denied(requestId);
  return asMember(ctx, async (around) => {
    const none: AboutMeTextResponse = { text: null };
    // Asked at every question and every Enhance: most members have none.
    const rows = await createKnowledgeRepository(around.executor).list(orgId, actor.subjectId);
    if (!rows.some((r) => r.role === ABOUT && r.on)) return successResponse(none, requestId);
    const { about } = await read(around);
    // What others can open they may have written, and it would be read as the member's own words.
    if (!about?.live || !about.row.on || (await isShared(around.executor, orgId, about.row.pageId, actor.subjectId))) return successResponse(none, requestId);
    const content = await handleGetContent({ ...ctx, request: new Request("https://pages.internal/about?format=markdown") }, about.row.pageId as Uuid);
    if (!content.ok) throw new NotNow();
    const { markdown } = ((await content.json()) as { data: { markdown: string } }).data;
    return successResponse({ text: // Never half a character at the end.
      markdown.trim().slice(0, ABOUT_ME_MAX).replace(/[\uD800-\uDBFF]$/, "") || null } satisfies AboutMeTextResponse, requestId);
  });
}
