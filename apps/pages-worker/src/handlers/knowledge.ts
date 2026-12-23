// keeper-knowledge KE-1 (design §1): a member's People, Companies and Tasks.
//
//   GET    /knowledge             where they are, and which columns Keeper fills
//   POST   /knowledge             { roles? }   makes them, or turns them back on
//   PUT    /knowledge/{role}      { databaseId, columns?, allowShared? }   uses a database the member has
//   DELETE /knowledge/{role}      Keeper stops filling it; the database stays
//   POST   /knowledge/fill        one meeting's people, from meetings-worker only (KE-2)
//
// They are the caller's own: no one else's can be named here, by an owner of
// the workspace either, and an agent or an API key has none.
//
// Making them: the ids of the pages and of their columns are written first
// (kp_role_databases), then each page with all that is in it in one batch. So
// a set-up that stopped goes on where it was, and two at once make one set.

import {
  KNOWLEDGE_COLUMNS,
  KNOWLEDGE_ERROR_CODES,
  KNOWLEDGE_ROLES,
  fitsColumn,
  matchColumns,
  missingRequired,
  type FillKnowledgeRequest,
  type KnowledgeColumn,
  type KnowledgeRole,
} from "@saas/contracts/knowledge";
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
import { newOptionId, pagePublicId, parsePagePublicId, parsePropertyPublicId, propertyPublicId } from "../ids.js";
import { fillMeeting } from "../knowledge/fill.js";
import { asMatchable, HOME, isShared, liveDatabases, presentKnowledge, readKnowledge, type Knowledge, type RoleNow } from "../knowledge/roles.js";
import { keyAfter } from "../positions.js";
import { appendToPage } from "./doc.js";
import { otherDatabase, relationOf } from "./relations.js";
import { appendPageEvent, POSITION_ATTEMPTS, readSmallJsonObject, unavailable, withDatabase, type RouteContext } from "./shared.js";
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
}

/** A member of the workspace, in person; anyone else finds nothing. */
async function asMember(ctx: RouteContext, run: (around: Around) => Promise<Response>): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (notAPerson(actor) || !(await workspaceAccess(bindings, actor, orgId, requestId)).member) return denied(requestId);
  const canSetUp = atLeast((await sectionAccess(bindings, actor, orgId, null, requestId)).level, "edit");
  return withDatabase(bindings.db, requestId, (repo, executor) => run({ ctx, bindings, repo, executor, canSetUp }));
}

const read = ({ ctx, bindings, executor }: Around) => readKnowledge(executor, bindings, ctx.actor, ctx.orgId, ctx.requestId);

async function answer(around: Around): Promise<Response> {
  const { ctx, executor, canSetUp } = around;
  return successResponse(await presentKnowledge(executor, ctx.orgId, ctx.actor.subjectId, await read(around), canSetUp), ctx.requestId);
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
  const { orgId, actor } = around.ctx;
  const note = addColumnsStatement(orgId, actor.subjectId, now.role, now.row.pageId, { [column.key]: column.id }, at);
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
  { ctx, repo, executor }: Around,
  input: { id: string; parentId: Uuid | null; kind: "page" | "database"; title: string; icon: string; restrict: boolean; with: SqlStatement[] },
): Promise<boolean> {
  const { orgId, actor } = ctx;
  const id = input.id as Uuid;
  for (let attempt = 0; attempt < POSITION_ATTEMPTS; attempt += 1) {
    const last = await repo.lastChildPosition(orgId, input.parentId, null);
    if (!last.ok) throw new NotNow();
    const at = new Date();
    const made = await repo.createPage({
      id,
      orgId,
      parentId: input.parentId,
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
  const { orgId, actor } = ctx;
  const owner = actor.subjectId;
  const table = createKnowledgeRepository(executor);
  const before = await read(around);
  const at = new Date();
  for (const role of wanted) if (before.roles[role]?.live && !before.roles[role].row.on) await table.setOn(orgId, owner, role, true, at);
  const making = wanted.filter((role) => !before.roles[role]?.live);
  if (making.length === 0) return;

  // A page that was never made keeps the id it was given; one that is in the
  // trash, or no longer the member's to edit, is left there and gets another.
  const claims: Parameters<typeof table.claim>[2][number][] = [];
  const home = before.home;
  if (!home || (home.page && !home.live)) claims.push({ role: HOME, pageId: crypto.randomUUID(), columns: {}, ...(home ? { replaces: home.row.pageId } : {}) });
  for (const role of making) {
    const now = before.roles[role];
    if (now && !now.page) {
      if (!now.row.on) await table.setOn(orgId, owner, role, true, at);
      continue;
    }
    const columns = Object.fromEntries(KNOWLEDGE_COLUMNS[role].filter((c) => !c.relatesTo).map((c) => [c.key, crypto.randomUUID() as string]));
    claims.push({ role, pageId: crypto.randomUUID(), columns, ...(now ? { replaces: now.row.pageId } : {}) });
  }
  await table.claim(orgId, owner, claims, at);

  let knowledge = await read(around);
  const homeId = knowledge.home!.row.pageId as Uuid;
  const madeHome = !knowledge.home!.page && (await makePage(around, { id: homeId, parentId: null, kind: "page", title: "Knowledge", icon: "📇", restrict: true, with: [] }));
  // The member may have shared the page since: what is new is still only theirs.
  const restrict = await isShared(executor, orgId, homeId, owner);
  const made: RoleNow[] = [];
  for (const role of making) {
    const now = knowledge.roles[role]!;
    if (!now.page && (await makeDatabase(around, knowledge, now, making, homeId, restrict))) made.push(now);
    knowledge = await read(around);
  }
  if (!madeHome || made.length === 0) return;
  const blocks: PageBlockInput[] = [
    { type: "paragraph", content: [{ type: "text", text: "The people and companies you meet, and what you said you would do. Only you can open this page, and everything on it is yours to rename, change, share or delete.", styles: {} }] },
    ...made.map((r) => ({ type: "paragraph", content: [{ type: "pageLink", props: { pageId: pagePublicId(r.row.pageId) } }] })),
  ];
  // A page without its words is still the page.
  await appendToPage(ctx, bindings, around.repo, executor, { pageId: homeId, blocks, replaceBlockIds: [seedBlockIdForPage(pagePublicId(homeId))] }).catch(() => null);
}

async function makeDatabase(around: Around, knowledge: Knowledge, now: RoleNow, making: readonly KnowledgeRole[], homeId: Uuid, restrict: boolean): Promise<boolean> {
  const { orgId, actor } = around.ctx;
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
      addColumnsStatement(orgId, actor.subjectId, role, id, columns, at),
      ...beside,
    ],
  });
}

export async function handleSetUpKnowledge(ctx: RouteContext): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const roles = body.roles ?? KNOWLEDGE_ROLES;
  if (!Array.isArray(roles) || roles.length === 0 || !roles.every((r) => KNOWLEDGE_ROLES.includes(r as KnowledgeRole))) {
    return validationError(ctx.requestId, { roles: [`Must be some of ${KNOWLEDGE_ROLES.join(", ")}`] });
  }
  return asMember(ctx, async (around) => {
    if (!around.canSetUp) return errorResponse("forbidden", "Your role here cannot create pages", 403, ctx.requestId);
    await setUp(around, KNOWLEDGE_ROLES.filter((r) => roles.includes(r)));
    return answer(around);
  });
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
    const { bindings, repo, executor } = around;
    if (!atLeast(await accessTo(bindings, actor, orgId, databaseId, requestId), "edit")) return denied(requestId);
    const page = await repo.getPage(orgId, databaseId);
    if (!page.ok && page.error.kind !== "not_found") return unavailable(requestId);
    if (!page.ok || page.value.kind !== "database" || page.value.trashedAt) return denied(requestId);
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
    if (body.allowShared !== true && (await isShared(executor, orgId, databaseId, actor.subjectId))) {
      return errorResponse(KNOWLEDGE_ERROR_CODES.SHARED, "Other people can open this database, and would see what Keeper adds from your meetings", 409, requestId);
    }

    // What links it to the member's other databases, where it has nothing yet.
    const at = new Date();
    const stored: Record<string, string> = Object.fromEntries(Object.entries(columns).map(([key, v]) => [key, parsePropertyPublicId(v)!]));
    const now: RoleNow = { role, row: { role, pageId: databaseId, columns: stored, on: true, sharedOk: body.allowShared === true, since: at.toISOString() }, page: page.value, live: true, properties: [...listed.value], columns: new Map() };
    const statements: SqlStatement[] = [useDatabaseStatement(orgId, actor.subjectId, role, databaseId, stored, body.allowShared === true, at)];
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
        if (otherEnd && far && otherDatabase(relationOf(own)!) === other.row.pageId) statements.push(addColumnsStatement(orgId, actor.subjectId, other.role, other.row.pageId, { [otherEnd.key]: far }, at));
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
    if (!(await createKnowledgeRepository(around.executor).setOn(ctx.orgId, ctx.actor.subjectId, role, false, new Date()))) return denied(ctx.requestId);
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
export async function handleFillKnowledge(ctx: RouteContext): Promise<Response> {
  const { requestId } = ctx;
  if (ctx.request.headers.get("x-internal-caller") !== "meetings-worker" || new URL(ctx.request.url).hostname !== "pages.internal") return denied(requestId);
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const fill = readFill(body);
  const meetingId = fill && parsePagePublicId(fill.meetingPageId);
  if (!fill || !meetingId) return validationError(requestId, { body: ["Is not a meeting to fill from"] });
  return asMember(ctx, async ({ bindings, repo, executor }) => successResponse(await fillMeeting(ctx, bindings, repo, executor, meetingId, fill), requestId));
}
