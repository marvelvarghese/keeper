// An API key never holds more than the person who made it does now.
//
// A key's own role is written once, when it is made, and compared with its
// maker's each time the key's roles are read. It is not written over: every way
// a role can change is covered, and a key gets its role back with its maker.
// Keys can be made with keys: the person who made the first one counts.

import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import { uuidFromPublicId } from "../ids/index.js";

type Row = Record<string, unknown>;

/** A role somebody holds: `projectId` is null for one in the whole workspace. */
export interface HeldRole {
  role: string;
  projectId: string | null;
}

const PROJECT_RANK = ["project_admin", "project_builder", "project_viewer"] as const;

/** What a workspace role gives a key made by somebody who has it. As when it is made: an admin may make a billing key, and not an owner's. */
const GIVES: Readonly<Record<string, readonly string[]>> = {
  owner: ["owner", "admin", "builder", "viewer", "billing_admin"],
  admin: ["admin", "builder", "viewer", "billing_admin"],
  builder: ["builder", "viewer"],
  viewer: ["viewer"],
  billing_admin: ["billing_admin"],
};

/** What a key's workspace role can be lowered to, highest first. Not an admin's to billing_admin: that has permissions an admin's lacks. */
const LOWERS_TO: Readonly<Record<string, readonly string[]>> = {
  ...GIVES,
  admin: ["admin", "builder", "viewer"],
};

/** The same in each project. */
const IN_PROJECT: Readonly<Record<string, string>> = {
  owner: "project_admin",
  admin: "project_admin",
  builder: "project_builder",
  viewer: "project_viewer",
};

/** The role a key has while its maker holds `maker`, or null for none. */
export function heldToMaker(key: HeldRole, maker: readonly HeldRole[]): string | null {
  const workspace = maker.filter((m) => m.projectId === null).map((m) => m.role);
  if (key.projectId === null) {
    return (LOWERS_TO[key.role] ?? []).find((role) => workspace.some((m) => GIVES[m]?.includes(role))) ?? null;
  }
  const rank = (role: string | undefined) => (PROJECT_RANK as readonly string[]).indexOf(role ?? "");
  const own = rank(key.role);
  const theirs = [...workspace.map((m) => IN_PROJECT[m]), ...maker.filter((m) => m.projectId === key.projectId).map((m) => m.role)].map(rank).filter((r) => r >= 0);
  if (own < 0 || theirs.length === 0) return null;
  return PROJECT_RANK[Math.max(own, Math.min(...theirs))]!;
}

/** Longer chains of keys made with keys than this give nothing. */
const CHAIN_MAX = 64;

/**
 * `person` is who made the key $2, or the key it was made with, and so on. In a
 * workspace that was made with another's key, that key is a member of it as a
 * person is, and has no principal there: it is who made the keys.
 */
const PERSON = `WITH RECURSIVE made (maker, depth) AS (
  SELECT created_by, 1 FROM identity_service_principals WHERE org_id = $1 AND id = $2
  UNION ALL SELECT s.created_by, made.depth + 1 FROM made CROSS JOIN identity_service_principals s
             WHERE s.id = made.maker AND s.org_id = $1 AND made.depth < ${CHAIN_MAX}),
person (id) AS (
  SELECT m.subject_id FROM made JOIN membership_organization_members m
      ON m.org_id = $1 AND m.subject_id IN ('usr_' || replace(made.maker, '-', ''), 'sp_' || replace(made.maker, '-', '')) AND m.status = 'active')`;

/**
 * The live role rows of an API key (`sp_…`), each with the role it has now and
 * without those that have none. Somebody who left the workspace holds nothing.
 */
export async function keyRoleRows(executor: SqlExecutor, orgId: string, subjectId: string): Promise<Row[]> {
  const key = [orgId, uuidFromPublicId(subjectId, "sp") ?? ""];
  const [own, principal, roles, groups] = await executeBatch(executor, [
    { text: `SELECT * FROM membership_role_assignments WHERE org_id = $1 AND subject_id = $2 AND revoked_at IS NULL`, params: [orgId, subjectId] },
    { text: `SELECT 1 AS one FROM identity_service_principals WHERE org_id = $1 AND id = $2`, params: key },
    {
      text: `${PERSON} SELECT ra.role, ra.scope_kind, ra.scope_ref FROM person JOIN membership_role_assignments ra
               ON ra.org_id = $1 AND ra.subject_id = person.id AND ra.revoked_at IS NULL`,
      params: key,
    },
    {
      text: `${PERSON} SELECT pr.role, 'project' AS scope_kind, pr.project_id AS scope_ref FROM person
               JOIN membership_group_members gm ON gm.org_id = $1 AND gm.user_id = person.id
               JOIN membership_groups g ON g.id = gm.group_id AND g.org_id = $1 AND g.deleted_at IS NULL
               JOIN membership_group_project_roles pr ON pr.group_id = g.id AND pr.org_id = $1`,
      params: key,
    },
  ]);
  const rows = own!.rows as Row[];
  // A key's principal is in the workspace it was made in. In one it made itself it has no maker to compare with.
  if (principal!.rows.length === 0) return rows;
  const held = (r: Row): HeldRole => ({ role: String(r.role), projectId: r.scope_kind === "project" ? String(r.scope_ref) : null });
  const maker = [...roles!.rows, ...groups!.rows].map((r) => held(r as Row));
  return rows.flatMap((row) => {
    const role = heldToMaker(held(row), maker);
    return role === null ? [] : [{ ...row, role }];
  });
}
