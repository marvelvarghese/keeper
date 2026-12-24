// keeper-knowledge KE-1 (design §1): the databases that hold a member's
// people, companies and tasks, as they are now. The table says which page
// plays which role; whether that page is still there and still the member's to
// edit, and which of the columns are left, is read each time.

import { KNOWLEDGE_COLUMNS, KNOWLEDGE_ROLES, fitsColumn, type KnowledgeResponse, type KnowledgeRole, type PublicKnowledgeRole } from "@saas/contracts/knowledge";
import type { SqlExecutor } from "@saas/db/d1";
import { createDatabasesRepository, createKnowledgeRepository, type DbProperty, type RoleDatabase } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository, createSharingRepository, type Page } from "@saas/db/pages";
import { atLeast, resolveAccess } from "../access.js";
import type { ActorContext, PageRouteEnv } from "../authz.js";
import { pagePublicId, propertyPublicId } from "../ids.js";

/** The page that holds the databases, in the same table. */
export const HOME = "home";
/** The member's page about themselves (KE-8): `on` when Keeper may read it. */
export const ABOUT = "about";

export interface RoleNow {
  role: KnowledgeRole;
  row: RoleDatabase;
  /** The page, whatever became of it; null when it was never made, or is gone for good. */
  page: Page | null;
  /** There, a database, and the member's to edit. */
  live: boolean;
  properties: DbProperty[];
  /** Column key → property, only those that are still there and still fit. */
  columns: Map<string, DbProperty>;
}

export interface Knowledge {
  about: { row: RoleDatabase; page: Page | null; live: boolean } | null;
  home: { row: RoleDatabase; page: Page | null; live: boolean } | null;
  roles: Partial<Record<KnowledgeRole, RoleNow>>;
}

export class KnowledgeUnavailable extends Error {}

/**
 * The actor's own, or those of `owner`: a teamspace (KE-4), as far as the actor
 * may edit them. Throws KnowledgeUnavailable when something could not be read: "gone" and "not known"
 * are not the same.
 */
export async function readKnowledge(executor: SqlExecutor, bindings: PageRouteEnv, actor: ActorContext, orgId: Uuid, requestId: string, owner: string = actor.subjectId): Promise<Knowledge> {
  const rows = await createKnowledgeRepository(executor).list(orgId, owner);
  if (rows.length === 0) return { home: null, about: null, roles: {} };
  const pages = createPagesRepository(executor);
  const databases = createDatabasesRepository(executor);
  const levels = await resolveAccess(bindings, actor, orgId, rows.map((r) => r.pageId), requestId);
  const read = async (row: RoleDatabase, kind: string) => {
    const found = await pages.getPage(orgId, row.pageId as Uuid);
    if (!found.ok && found.error.kind !== "not_found") throw new KnowledgeUnavailable();
    const page = found.ok ? found.value : null;
    if (!page || page.kind !== kind || page.trashedAt) return { row, page, live: false };
    let level = levels.get(row.pageId) ?? "none";
    // Made since the levels were asked, by another set-up: it is there, and not closed.
    if (level === "none") level = (await resolveAccess(bindings, actor, orgId, [row.pageId], requestId)).get(row.pageId) ?? "none";
    return { row, page, live: atLeast(level, "edit") };
  };
  const homeRow = rows.find((r) => r.role === HOME);
  const aboutRow = rows.find((r) => r.role === ABOUT);
  const readRole = async (role: KnowledgeRole): Promise<RoleNow | null> => {
    const row = rows.find((r) => r.role === role);
    if (!row) return null;
    const [now, listed] = await Promise.all([read(row, "database"), databases.listProperties(orgId, row.pageId)]);
    if (now.live && !listed.ok) throw new KnowledgeUnavailable();
    return { role, ...now, properties: now.live && listed.ok ? listed.value : [], columns: new Map() };
  };
  const [home, about, ...roles] = await Promise.all([homeRow ? read(homeRow, "page") : null, aboutRow ? read(aboutRow, "page") : null, ...KNOWLEDGE_ROLES.map(readRole)]);
  const out: Knowledge = { home, about, roles: {} };
  for (const now of roles) if (now) out.roles[now.role] = now;
  for (const now of Object.values(out.roles)) fillColumns(now, out);
  return out;
}

/** The databases of the roles that are there, by public id. */
export function liveDatabases(knowledge: Knowledge): Partial<Record<KnowledgeRole, string>> {
  return Object.fromEntries(Object.values(knowledge.roles).filter((r) => r.live).map((r) => [r.role, pagePublicId(r.row.pageId)]));
}

function fillColumns(now: RoleNow, knowledge: Knowledge): void {
  const databases = liveDatabases(knowledge);
  for (const column of KNOWLEDGE_COLUMNS[now.role]) {
    const property = now.properties.find((p) => p.id === now.row.columns[column.key]);
    if (property && fitsColumn(column, asMatchable(property), databases)) now.columns.set(column.key, property);
  }
}

export function asMatchable(p: DbProperty) {
  return { id: propertyPublicId(p.id), name: p.name, type: p.type, config: p.config as { targetDatabaseId?: string } };
}

/** Whether anyone but the member can open the page, on the web included. When it can't be told, yes. Published with a page above it, a page is on the web too; a database is not. */
export async function isShared(executor: SqlExecutor, orgId: Uuid, pageId: string, member: string): Promise<boolean> {
  const sharing = createSharingRepository(executor);
  const [chain, outsiders] = await Promise.all([sharing.chain(orgId, pageId as Uuid), sharing.outsiders(orgId, pageId as Uuid).catch(() => ({ public: true }))]);
  if (!chain.ok || !chain.value.restrictedAt) return true;
  if (chain.value.grants.some((g) => g.principal !== member)) return true;
  if (!outsiders.public) return false;
  const { rows } = await executor.execute(`SELECT 1 AS hit FROM kp_pages p WHERE p.org_id = $1 AND p.id = $2 AND (p.kind = 'page' OR EXISTS (SELECT 1 FROM kp_public_links l WHERE l.org_id = $1 AND l.page_id = p.id))`, [orgId, pageId]);
  return rows.length > 0;
}

/** A teamspace's databases are its people's: being shared is what they are for. */
export const isTeamspace = (owner: string) => owner.startsWith("prj_");

/** The member's page about themselves, as they see it. One that others can open is not read: they may write on it, too. */
async function presentAbout(executor: SqlExecutor, orgId: Uuid, owner: string, about: Knowledge["about"]): Promise<NonNullable<KnowledgeResponse["about"]>> {
  if (!about?.live) return { pageId: null, use: false, shared: false };
  return { pageId: pagePublicId(about.row.pageId), use: about.row.on, shared: await isShared(executor, orgId, about.row.pageId, owner) };
}

export async function presentKnowledge(executor: SqlExecutor, orgId: Uuid, owner: string, knowledge: Knowledge, canSetUp: boolean): Promise<KnowledgeResponse> {
  const roles = {} as Record<KnowledgeRole, PublicKnowledgeRole>;
  for (const role of KNOWLEDGE_ROLES) {
    const now = knowledge.roles[role];
    const shared = now?.live && !isTeamspace(owner) ? await isShared(executor, orgId, now.row.pageId, owner) : false;
    roles[role] = {
      state: !now ? "none" : now.live && now.row.on ? "on" : "off",
      databaseId: now?.live ? pagePublicId(now.row.pageId) : null,
      title: now?.live ? now.page!.title : "",
      columns: now ? Object.fromEntries([...now.columns].map(([key, p]) => [key, propertyPublicId(p.id)])) : {},
      shared,
      waiting: shared && Boolean(now?.row.on) && !now?.row.sharedOk,
    };
  }
  return {
    pageId: knowledge.home?.live ? pagePublicId(knowledge.home.row.pageId) : null,
    canSetUp,
    roles,
    ...(isTeamspace(owner) ? {} : { about: await presentAbout(executor, orgId, owner, knowledge.about) }),
  };
}
