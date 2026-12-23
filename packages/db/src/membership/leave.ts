// keeper-teams KT-7: a person leaves the workspace. Their row, roles, groups
// and the entries that say so are one batch, all of it or none: D1 has no
// transaction, and a removal left half done cannot be told from a done one.

import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { RecordGroupChange, SubjectGroups } from "./groups.js";
import type { ProjectMemberRole } from "./project-members.js";
import type { MembershipResult } from "./types.js";

/** What somebody has as they leave. */
export interface Leaving {
  memberId: string;
  subjectType: string;
  joinedAt: Date;
  roles: Array<{ role: string; scopeKind: string; scopeRef: string | null }>;
  /** `kept`: their row in it stays, and counts again if they come back. */
  groups: Array<{ id: string; name: string; kept: boolean }>;
  /** What those groups gave them, kept or not. */
  projectRoles: SubjectGroups["projectRoles"];
  /** The projects (bare UUIDs) nobody owns once they are gone. */
  ownerless: string[];
}

/**
 * `since` marks the removal: it stays the same until they are let in again.
 * `last_owner`: they stay a member, as the only owner, or as any owner with `keepOwner`.
 */
export type LeaveOutcome = { kind: "left"; was: Leaving; since: string } | { kind: "last_owner" } | { kind: "not_a_member"; since: string };

export interface LeaveInput {
  orgId: Uuid;
  subjectId: string;
  at: Date;
  /** An owner stays, even when there is another. */
  keepOwner?: boolean;
  /** Leave their rows in the groups SCIM manages: the directory still has them there. A row counts only for a member. */
  keepManagedGroups?: boolean;
  /** Revokes the invitations waiting for this email. */
  email?: string | null;
  /** The `since` this answered before. While it still holds, an invitation is from after it: somebody's own decision, which stays. */
  done?: string | null;
  /** The id of a row for somebody who has none. It says they are out, so only an invitation or the directory lets them in. */
  barAs?: string;
  /** The entries of the removal. The first ones are written with it whatever happens; put its own first. */
  record: (was: Leaving) => RecordGroupChange[];
  recordInvitation?: (invitation: { id: string; role: string }) => RecordGroupChange;
}

/** How often somebody may be let in or taken out by others meanwhile, before this says it could not. */
const TRIES = 3;
/** Entries written in the batch. A person with more groups and teamspaces than this has the rest written after it. */
const ENTRIES_MAX = 200;

const OWNER = `ra.role = 'owner' AND ra.scope_kind = 'organization' AND ra.revoked_at IS NULL`;
const member = (n: number) => `EXISTS (SELECT 1 FROM membership_organization_members WHERE org_id = $${n} AND subject_id = $${n + 1} AND status = 'active')`;
const gone = (n: number) => `NOT ${member(n)}`;
const noOwner = (n: number) => `NOT EXISTS (SELECT 1 FROM membership_role_assignments ra WHERE ra.org_id = $${n} AND ra.subject_id = $${n + 1} AND ${OWNER})`;
/** They are a member, and not an owner. Asked in the batch, so somebody made an owner meanwhile stays. */
const memberNotOwner = (n: number) => `${member(n)} AND ${noOwner(n)}`;
/** They are a member, and not the only owner. Asked in the batch, so of two owners who go at once one stays. */
const memberNotOnlyOwner = (n: number) => `${member(n)}
      AND (${noOwner(n)}
           OR EXISTS (SELECT 1 FROM membership_role_assignments ra
                        JOIN membership_organization_members om ON om.org_id = ra.org_id AND om.subject_id = ra.subject_id AND om.status = 'active'
                       WHERE ra.org_id = $${n} AND ra.subject_id <> $${n + 1} AND ${OWNER}))`;
const PENDING = `status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL`;

type Row = Record<string, unknown>;

/**
 * Takes a person out of the workspace, their teamspaces and their groups. For
 * somebody who is out already it only clears what an earlier removal left.
 */
export async function leaveOrganization(executor: SqlExecutor, input: LeaveInput): Promise<MembershipResult<LeaveOutcome>> {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const left = await leaveOnce(executor, input);
    if (left !== "changed") return left;
  }
  return { ok: false, error: { kind: "internal", message: "Failed to remove the member" } };
}

/** `changed`: they were let in, or taken out by somebody else, after this read, so what it wrote asked the wrong thing. */
async function leaveOnce(executor: SqlExecutor, input: LeaveInput): Promise<MembershipResult<LeaveOutcome> | "changed"> {
  const { orgId, subjectId, keepManagedGroups = false } = input;
  const mayLeave = input.keepOwner ? memberNotOwner : memberNotOnlyOwner;
  const at = input.at.toISOString();
  const email = input.email?.trim().toLowerCase() ?? "";
  const who = [orgId, subjectId];
  try {
    const read = await executeBatch(executor, [
      { text: `SELECT id, subject_type, status, created_at, updated_at FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2`, params: who },
      {
        text: `SELECT r.role, r.scope_kind, r.scope_ref,
                      (r.scope_kind = 'project' AND r.subject_type = 'user' AND r.role = 'project_admin' AND NOT EXISTS (
                        SELECT 1 FROM membership_role_assignments o
                          JOIN membership_organization_members om ON om.org_id = o.org_id AND om.subject_id = o.subject_id AND om.status = 'active'
                         WHERE o.org_id = $1 AND o.scope_kind = 'project' AND o.scope_ref = r.scope_ref AND o.subject_id <> $2
                           AND o.subject_type = 'user' AND o.role = 'project_admin' AND o.revoked_at IS NULL)) AS alone
                 FROM membership_role_assignments r WHERE r.org_id = $1 AND r.subject_id = $2 AND r.revoked_at IS NULL`,
        params: who,
      },
      {
        text: `SELECT gm.group_id, g.name, g.scim_id IS NOT NULL AS managed, pr.project_id, pr.role
                 FROM membership_group_members gm
                 JOIN membership_groups g ON g.id = gm.group_id
                 LEFT JOIN membership_group_project_roles pr ON pr.group_id = gm.group_id AND pr.org_id = $1
                WHERE gm.org_id = $1 AND gm.user_id = $2`,
        params: who,
      },
      { text: `SELECT id, role FROM membership_organization_invitations WHERE org_id = $1 AND email_lower = $2 AND ${PENDING}`, params: [orgId, email] },
    ]);
    const [members = [], roles = [], groups = [], waiting = []] = read.map((r) => r.rows as Row[]);

    const row = members[0];
    const active = row?.status === "active";
    const again = !active && row !== undefined && row.updated_at === input.done;
    const was: Leaving = {
      memberId: String(row?.id ?? ""),
      subjectType: String(row?.subject_type ?? "user"),
      joinedAt: new Date(String(row?.created_at ?? at)),
      roles: roles.map((r) => ({ role: String(r.role), scopeKind: String(r.scope_kind), scopeRef: (r.scope_ref as string | null) ?? null })),
      groups: [...new Map(groups.map((r) => [String(r.group_id), { id: String(r.group_id), name: String(r.name), kept: keepManagedGroups && Number(r.managed) === 1 }])).values()],
      projectRoles: groups.flatMap((r) => (r.project_id ? [{ groupId: String(r.group_id), projectId: String(r.project_id), role: r.role as ProjectMemberRole }] : [])),
      ownerless: [...new Set(roles.filter((r) => Number(r.alone) === 1).map((r) => String(r.scope_ref)))],
    };

    // What comes before their row asks whether they may go; what comes after it, whether they are gone.
    const holds = active ? mayLeave : gone;
    const entries = active ? input.record(was) : [];
    const { recordInvitation } = input;
    const invitations: SqlStatement[] = (again ? [] : waiting).flatMap((r) => {
      const id = String(r.id);
      const waits = (n: number) => `EXISTS (SELECT 1 FROM membership_organization_invitations WHERE id = $${n} AND ${PENDING}) AND ${holds(n + 1)}`;
      return [
        ...(recordInvitation ? recordInvitation({ id, role: String(r.role) })((n) => ({ where: waits(n), params: [id, ...who] })) : []),
        { text: `UPDATE membership_organization_invitations SET status = 'revoked', revoked_at = $4 WHERE id = $1 AND ${PENDING} AND ${holds(2)}`, params: [id, ...who, at] },
      ];
    });
    const leaving: SqlStatement[] = active
      ? [{ text: `UPDATE membership_organization_members SET status = 'removed', updated_at = $3 WHERE org_id = $1 AND subject_id = $2 AND ${mayLeave(1)} RETURNING id`, params: [...who, at] }]
      : !row && input.barAs
        ? [
            {
              text: `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, status, created_at, updated_at)
                     VALUES ($3, $1, $2, 'user', 'removed', $4, $4) ON CONFLICT DO NOTHING`,
              params: [...who, input.barAs, at],
            },
          ]
        : [];
    const results = await executeBatch(executor, [
      ...entries.slice(0, ENTRIES_MAX).flatMap((record) => record((n) => ({ where: mayLeave(n), params: who }))),
      ...invitations,
      ...leaving,
      { text: `UPDATE membership_role_assignments SET revoked_at = $3 WHERE org_id = $1 AND subject_id = $2 AND revoked_at IS NULL AND ${gone(1)}`, params: [...who, at] },
      {
        text: `DELETE FROM membership_group_members WHERE org_id = $1 AND user_id = $2 AND ${gone(1)}${
          keepManagedGroups ? ` AND group_id IN (SELECT id FROM membership_groups WHERE org_id = $1 AND scim_id IS NULL)` : ""
        }`,
        params: who,
      },
      { text: `SELECT status, updated_at FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2`, params: who },
    ]);
    const now = results.at(-1)?.rows[0] as Row | undefined;
    const since = String(now?.updated_at ?? at);
    if (now?.status === "active") return active ? { ok: true, value: { kind: "last_owner" } } : "changed";
    if (!active) return { ok: true, value: { kind: "not_a_member", since } };
    if ((results.at(-4)?.rows.length ?? 0) === 0) return "changed";
    for (let i = ENTRIES_MAX; i < entries.length; i += 25) {
      // They are out: an entry that fails here must not make it look as if they were not.
      await executeBatch(executor, entries.slice(i, i + 25).flatMap((record) => record((n) => ({ where: `$${n} = 1`, params: [1] })))).catch(() => undefined);
    }
    return { ok: true, value: { kind: "left", was, since } };
  } catch (err) {
    console.error("[membership] Failed to remove a member", { name: typeof (err as { name?: unknown })?.name === "string" ? (err as Error).name : undefined });
    return { ok: false, error: { kind: "internal", message: "Failed to remove the member" } };
  }
}
