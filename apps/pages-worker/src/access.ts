// keeper-sharing KS-4: the one access function (design §2). Every route that
// answers with page data asks it, through `requireAccess` for one page or
// `resolveAccess` for a list.
//
// Levels: none < view < comment < edit < full. The rule: walk from the page
// up its ancestors collecting grants, stopping after the first restricted
// page (the page itself included). If the walk reaches the top without one,
// the workspace rule applies too: every member at their workspace level. The
// caller's access is the highest grant that matches them. There are no
// denies: a restriction cuts inheritance, nothing subtracts a grant.
//
// Matching: `usr_…` matches the caller only while they are a member;
// `email:<address>` matches the caller's email (a guest, member or not);
// `workspace` matches any member, at the grant's level capped by theirs;
// `sp_…` (KU-2) matches an API key, capped by the key's workspace level too: a
// key made to read never writes, whoever shares a page with it.
// The workspace level comes from the role through the policy engine, as
// `isAllowed` always decided it: purge → full, update → edit, comment →
// comment, read → view.

import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import type { ActorContext, PageRouteEnv } from "./authz.js";
import { fetchAuthorizationContext } from "./membership-client.js";
import { authorizeViaPolicy } from "./policy-client.js";

export const LEVELS = ["none", "view", "comment", "edit", "full"] as const;
export type Level = (typeof LEVELS)[number];

export function rank(level: Level): number {
  return LEVELS.indexOf(level);
}

export function atLeast(level: Level, minimum: Level): boolean {
  return rank(level) >= rank(minimum);
}

function max(a: Level, b: Level): Level {
  return rank(a) >= rank(b) ? a : b;
}

function min(a: Level, b: Level): Level {
  return rank(a) <= rank(b) ? a : b;
}

/** The level a page action needs. */
export const ACTION_LEVEL: Record<string, Level> = {
  "page.read": "view",
  "page.comment": "comment",
  "page.update": "edit",
  "page.create": "edit",
  "page.delete": "edit",
  "page.purge": "full",
};

/** At most this many pages are resolved by one call (one JSON parameter). */
export const RESOLVE_MAX = 200;
/** Chains are walked at most this deep. */
export const MAX_DEPTH = 64;

export interface WorkspaceAccess {
  /** The caller's level by the workspace rule; none for a non-member. */
  level: Level;
  member: boolean;
}

// One membership call and the policy decisions per (request, caller, org): a
// handler that checks several pages pays for them once. Keyed by the bindings
// object `requireBindings` makes for each request (never by a request id a
// caller could repeat), so nothing is reused across requests.
const workspaceCache = new WeakMap<PageRouteEnv, Map<string, Promise<WorkspaceAccess>>>();

/** The caller's level in the workspace by its role, as the policy engine decides it. */
export function workspaceAccess(bindings: PageRouteEnv, actor: ActorContext, orgId: Uuid, requestId: string): Promise<WorkspaceAccess> {
  const key = `${actor.subjectType}\u0000${actor.subjectId}\u0000${orgId}`;
  let perRequest = workspaceCache.get(bindings);
  if (!perRequest) {
    perRequest = new Map();
    workspaceCache.set(bindings, perRequest);
  }
  const cached = perRequest.get(key);
  if (cached) return cached;
  const computed = (async (): Promise<WorkspaceAccess> => {
    const context = await fetchAuthorizationContext(bindings.membership, actor.subjectId, actor.subjectType, orgId, requestId);
    if (!context.ok) return { level: "none", member: false };
    const resource = { kind: "page", orgId };
    const allows = await Promise.all(
      (["page.purge", "page.update", "page.comment", "page.read"] as const).map((action) =>
        authorizeViaPolicy(bindings.policy, actor.subjectId, actor.subjectType, action, resource, context.memberships, requestId).then(
          (d) => d.allow,
        ),
      ),
    );
    const level: Level = allows[0] ? "full" : allows[1] ? "edit" : allows[2] ? "comment" : allows[3] ? "view" : "none";
    // KU-2 review: a viewer may comment, but the app sells a viewer's key as
    // "Read", so it only reads.
    if (level === "comment" && actor.subjectType === "service_principal") return { level: "view", member: true };
    return { level, member: level !== "none" };
  })();
  perRequest.set(key, computed);
  // A failed call is not remembered.
  computed.catch(() => perRequest.delete(key));
  return computed;
}

interface ChainRow {
  start_id: string;
  page_id: string;
  /** The page's own parent: a chain whose deepest row still has one was cut by the depth limit. */
  parent_id?: string | null;
  /** KS-5: when the page is in the trash (a confined agent's root must not be). */
  trashed_at?: string | null;
  depth: number;
  restricted: string | null;
  principal: string | null;
  role: string | null;
}

/** Every chain at once: each page, its ancestors with their depth, restriction and grants. */
export const CHAIN_SQL = `
WITH RECURSIVE chain(start_id, page_id, parent_id, trashed_at, depth) AS (
  SELECT id, id, parent_id, trashed_at, 0 FROM kp_pages
   WHERE org_id = $1 AND id IN (SELECT value FROM json_each($2))
  UNION ALL
  SELECT c.start_id, p.id, p.parent_id, p.trashed_at, c.depth + 1
    FROM chain c JOIN kp_pages p ON p.org_id = $1 AND p.id = c.parent_id
   WHERE c.depth < ${MAX_DEPTH})
SELECT c.start_id, c.page_id, c.parent_id, c.trashed_at, c.depth, r.page_id AS restricted, g.principal, g.role
  FROM chain c
  LEFT JOIN kp_page_restrictions r ON r.page_id = c.page_id AND r.org_id = $1
  LEFT JOIN kp_page_grants g ON g.page_id = c.page_id AND g.org_id = $1
 ORDER BY c.start_id, c.depth`;

function grantLevel(role: string | null): Level {
  return role === "view" || role === "comment" || role === "edit" || role === "full" ? role : "none";
}

/**
 * The caller's level on each page from the chain rows: pure, so the rule is
 * tested on its own (tests/pages-worker/src/access.test.ts).
 */
export function decideAccess(
  rows: readonly ChainRow[],
  pageIds: readonly string[],
  caller: { subjectId: string; email: string | null; isUser?: boolean },
  workspace: WorkspaceAccess,
  /**
   * KS-5: an agent connection acting for the caller: capped at view (read)
   * or edit (write), and at none for a page whose chain does not hold its
   * root page, or whose root is in the trash. The member's own access is the
   * ceiling under that.
   */
  agent?: { access: "read" | "write"; rootPageId: string | null },
): Map<string, Level> {
  const byStart = new Map<string, ChainRow[]>();
  for (const row of rows) {
    const list = byStart.get(row.start_id) ?? [];
    list.push(row);
    byStart.set(row.start_id, list);
  }
  // KS-4 review: a guest grant is for a person signed in with that email, not
  // an API key or a service acting with its creator's email.
  const email = caller.email && caller.isUser !== false ? `email:${caller.email.trim().toLowerCase()}` : null;
  const out = new Map<string, Level>();
  for (const id of pageIds) {
    const chain = byStart.get(id);
    if (!chain || chain.length === 0) {
      out.set(id, "none");
      continue;
    }
    chain.sort((a, b) => a.depth - b.depth);
    let level: Level = "none";
    let cutAt: number | null = null;
    for (const row of chain) {
      if (cutAt !== null && row.depth > cutAt) break;
      if (row.principal) {
        const role = grantLevel(row.role);
        if (row.principal === caller.subjectId && workspace.member) level = max(level, caller.isUser === false ? min(role, workspace.level) : role);
        else if (email !== null && row.principal === email) level = max(level, role);
        else if (row.principal === "workspace" && workspace.member) level = max(level, min(role, workspace.level));
      }
      if (row.restricted && cutAt === null) cutAt = row.depth;
    }
    // KS-4 review: a chain the depth limit cut never met its top, so a
    // restriction may lie above it: fail closed rather than apply the
    // workspace rule.
    const deepest = chain[chain.length - 1]!;
    const truncated = cutAt === null && deepest.depth >= MAX_DEPTH && deepest.parent_id != null;
    if (truncated) level = "none";
    else if (cutAt === null) level = max(level, workspace.level);
    if (agent) {
      level = min(level, agent.access === "write" ? "edit" : "view");
      if (agent.rootPageId) {
        const root = chain.find((r) => r.page_id === agent.rootPageId);
        if (!root || root.trashed_at) level = "none";
      }
    }
    out.set(id, level);
  }
  return out;
}

/** The caller's level on each page (none for a page missing or of another org), up to RESOLVE_MAX ids. */
export async function resolveAccess(
  bindings: PageRouteEnv,
  actor: ActorContext,
  orgId: Uuid,
  pageIds: readonly string[],
  requestId: string,
): Promise<Map<string, Level>> {
  const ids = [...new Set(pageIds)];
  const out = new Map<string, Level>();
  if (ids.length === 0) return out;
  const workspace = await workspaceAccess(bindings, actor, orgId, requestId);
  const executor = createSqlExecutor(bindings.db);
  for (let i = 0; i < ids.length; i += RESOLVE_MAX) {
    const slice = ids.slice(i, i + RESOLVE_MAX);
    let rows: ChainRow[];
    try {
      rows = (await executor.execute<Record<string, unknown>>(CHAIN_SQL, [orgId, JSON.stringify(slice)])).rows as unknown as ChainRow[];
    } catch {
      // Unanswerable is none: nothing is shown that was not decided.
      for (const id of slice) out.set(id, "none");
      continue;
    }
    for (const [id, level] of decideAccess(rows, slice, { subjectId: actor.subjectId, email: actor.email ?? null, isUser: actor.subjectType === "user" }, workspace, actor.agent ? { access: actor.agent.access, rootPageId: actor.agent.rootPageId } : undefined)) {
      out.set(id, level);
    }
  }
  return out;
}

/** The caller's level on one page. */
export async function accessTo(bindings: PageRouteEnv, actor: ActorContext, orgId: Uuid, pageId: string, requestId: string): Promise<Level> {
  return (await resolveAccess(bindings, actor, orgId, [pageId], requestId)).get(pageId) ?? "none";
}

/** Keeps the items whose page the caller may at least view. */
export async function filterReadable<T>(
  bindings: PageRouteEnv,
  actor: ActorContext,
  orgId: Uuid,
  items: readonly T[],
  pageIdOf: (item: T) => string,
  requestId: string,
  minimum: Level = "view",
): Promise<T[]> {
  const levels = await resolveAccess(bindings, actor, orgId, items.map(pageIdOf), requestId);
  return items.filter((item) => atLeast(levels.get(pageIdOf(item)) ?? "none", minimum));
}

/**
 * KS-4 review: the nearest restricted page at or above `pageId` (null for the
 * top level, or when none is). A move that changes it changes who can open
 * the page, so it needs full access.
 */
export async function nearestRestriction(bindings: PageRouteEnv, orgId: Uuid, pageId: string | null): Promise<string | null | "unknown"> {
  return pageId === null ? null : restrictionAbove(createSqlExecutor(bindings.db), orgId, pageId);
}

/** `nearestRestriction` over an executor the caller already has. */
export async function restrictionAbove(executor: SqlExecutor, orgId: string, pageId: string): Promise<string | null | "unknown"> {
  try {
    const rows = (
      await executor.execute<Record<string, unknown>>(
        `WITH RECURSIVE chain(page_id, parent_id, depth) AS (
           SELECT id, parent_id, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
           UNION ALL
           SELECT p.id, p.parent_id, c.depth + 1 FROM chain c JOIN kp_pages p ON p.org_id = $1 AND p.id = c.parent_id
            WHERE c.depth < ${MAX_DEPTH})
         SELECT c.page_id FROM chain c JOIN kp_page_restrictions r ON r.page_id = c.page_id AND r.org_id = $1
          ORDER BY c.depth LIMIT 1`,
        [orgId, pageId],
      )
    ).rows;
    return rows[0] ? String(rows[0].page_id) : null;
  } catch {
    return "unknown";
  }
}

/** At most this many pages under one page are checked; a deeper tree is refused rather than half-checked. */
export const SUBTREE_MAX = 5000;

/**
 * KS-4 review: true when the caller holds at least `minimum` on every page an
 * operation on `rootId`'s subtree would touch — `live` descendants (trash),
 * those `trashedWith` it (restore), or its `trashed` subtree (purge). The
 * repository's statements take the whole subtree, restricted pages included,
 * so a page the caller cannot reach refuses the operation.
 */
export async function subtreeAllowed(
  bindings: PageRouteEnv,
  actor: ActorContext,
  orgId: Uuid,
  rootId: Uuid,
  mode: "live" | "trashed" | "trashedWith",
  minimum: Level,
  requestId: string,
): Promise<boolean> {
  // The same pages the repository's statements take (KS-4 review): trash walks
  // every descendant and takes the live ones; purge walks the trashed subtree;
  // restore takes every row trashed with the root, connected or not.
  const sql =
    mode === "trashedWith"
      ? `SELECT id FROM kp_pages WHERE org_id = $1 AND (id = $2 OR trashed_root = $2) LIMIT ${SUBTREE_MAX + 1}`
      : mode === "live"
        ? `WITH RECURSIVE sub(id) AS (
             SELECT id FROM kp_pages WHERE org_id = $1 AND id = $2
             UNION
             SELECT p.id FROM kp_pages p JOIN sub ON p.parent_id = sub.id WHERE p.org_id = $1
           )
           SELECT s.id FROM sub s JOIN kp_pages p ON p.id = s.id AND p.org_id = $1
            WHERE p.trashed_at IS NULL OR p.id = $2 LIMIT ${SUBTREE_MAX + 1}`
        : `WITH RECURSIVE sub(id) AS (
             SELECT id FROM kp_pages WHERE org_id = $1 AND id = $2
             UNION
             SELECT p.id FROM kp_pages p JOIN sub ON p.parent_id = sub.id WHERE p.org_id = $1 AND p.trashed_at IS NOT NULL
           )
           SELECT id FROM sub LIMIT ${SUBTREE_MAX + 1}`;
  let ids: string[];
  try {
    const rows = (await createSqlExecutor(bindings.db).execute<Record<string, unknown>>(sql, [orgId, rootId])).rows;
    ids = rows.map((r) => String(r.id));
  } catch {
    return false;
  }
  if (ids.length > SUBTREE_MAX) return false;
  const levels = await resolveAccess(bindings, actor, orgId, ids, requestId);
  return ids.every((id) => atLeast(levels.get(id) ?? "none", minimum));
}
