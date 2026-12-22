// keeper-teams KT-1: the people of one teamspace. A teamspace is a project,
// and its members are project-scoped rows of membership_role_assignments
// (design §1.1). Kept apart from MembershipRepository because only the
// project-member routes use it.
//
// Service principals hold project-scoped rows too (a project-scoped API key).
// They are never teamspace members: every statement here reads and writes
// `subject_type = 'user'` rows only, so a key never counts as an owner.

import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { MembershipResult } from "./types.js";

export const PROJECT_MEMBER_ROLES = ["project_admin", "project_builder", "project_viewer"] as const;
export type ProjectMemberRole = (typeof PROJECT_MEMBER_ROLES)[number];

export interface ProjectMember {
  subjectId: string;
  role: ProjectMemberRole;
  since: Date;
}

export type SetProjectMemberResult =
  | { kind: "set"; previousRole: ProjectMemberRole | null }
  /** The person already has exactly this role; nothing was written. */
  | { kind: "unchanged" }
  /** They are not an active member of the workspace. */
  | { kind: "not_a_member" }
  /** They are the teamspace's only owner, and the change would leave none. */
  | { kind: "last_owner" };

export type RemoveProjectMemberResult =
  | { kind: "removed"; previousRole: ProjectMemberRole }
  | { kind: "not_found" }
  | { kind: "last_owner" };

export interface ProjectMembersRepository {
  /**
   * True once anyone has ever held a role in the project, revoked rows
   * included: pages-worker gives every teamspace an owner as it creates it, so
   * a project nobody ever held is not a teamspace of this workspace.
   */
  isTeamspace(orgId: Uuid, projectId: Uuid): Promise<MembershipResult<boolean>>;
  /** Active members of the project who are active members of the workspace, oldest first. */
  list(orgId: Uuid, projectId: Uuid): Promise<MembershipResult<ProjectMember[]>>;
  set(input: { id: string; orgId: Uuid; projectId: Uuid; subjectId: string; role: ProjectMemberRole; at: Date }): Promise<MembershipResult<SetProjectMemberResult>>;
  remove(input: { orgId: Uuid; projectId: Uuid; subjectId: string; at: Date }): Promise<MembershipResult<RemoveProjectMemberResult>>;
}

const RANK: readonly string[] = PROJECT_MEMBER_ROLES;

/** The person's own active rows in the project. */
const OWN = `org_id = $1 AND scope_kind = 'project' AND scope_ref = $2 AND subject_id = $3
         AND subject_type = 'user' AND revoked_at IS NULL`;

/** Another person still owns the teamspace (an active member of the workspace). */
const ANOTHER_OWNER = `EXISTS (
           SELECT 1 FROM membership_role_assignments o
             JOIN membership_organization_members om
               ON om.org_id = o.org_id AND om.subject_id = o.subject_id AND om.status = 'active'
            WHERE o.org_id = $1 AND o.scope_kind = 'project' AND o.scope_ref = $2 AND o.subject_id <> $3
              AND o.subject_type = 'user' AND o.role = 'project_admin' AND o.revoked_at IS NULL)`;

function failure(message: string, cause: unknown): MembershipResult<never> {
  const e = cause as { name?: unknown; message?: unknown };
  console.error(`[project-members] ${message}`, {
    name: typeof e?.name === "string" ? e.name : undefined,
    message: typeof e?.message === "string" ? e.message : undefined,
  });
  return { ok: false, error: { kind: "internal", message } };
}

export function createProjectMembersRepository(executor: SqlExecutor): ProjectMembersRepository {
  /** The highest role the person holds in the project (null when none). */
  async function roleOf(orgId: string, projectId: string, subjectId: string): Promise<{ role: ProjectMemberRole | null; rows: number }> {
    const { rows } = await executor.execute<Record<string, unknown>>(`SELECT role FROM membership_role_assignments WHERE ${OWN}`, [orgId, projectId, subjectId]);
    const held = rows.map((r) => String(r.role)).sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b));
    return { role: (held[0] as ProjectMemberRole | undefined) ?? null, rows: rows.length };
  }

  return {
    async isTeamspace(orgId, projectId) {
      try {
        const { rows } = await executor.execute(
          `SELECT 1 AS one FROM membership_role_assignments
            WHERE org_id = $1 AND scope_kind = 'project' AND scope_ref = $2 AND subject_type = 'user' LIMIT 1`,
          [orgId, projectId],
        );
        return { ok: true, value: rows.length > 0 };
      } catch (err) {
        return failure("Failed to look up the teamspace", err);
      }
    },

    async list(orgId, projectId) {
      try {
        const { rows } = await executor.execute<Record<string, unknown>>(
          `SELECT ra.subject_id, ra.role, ra.created_at
             FROM membership_role_assignments ra
             JOIN membership_organization_members m
               ON m.org_id = ra.org_id AND m.subject_id = ra.subject_id AND m.status = 'active'
            WHERE ra.org_id = $1 AND ra.scope_kind = 'project' AND ra.scope_ref = $2
              AND ra.subject_type = 'user' AND ra.revoked_at IS NULL
            ORDER BY ra.created_at, ra.subject_id`,
          [orgId, projectId],
        );
        // One line a person, at their highest role, should two rows ever stand.
        const byPerson = new Map<string, ProjectMember>();
        for (const row of rows) {
          const member: ProjectMember = {
            subjectId: String(row.subject_id),
            role: row.role as ProjectMemberRole,
            since: new Date(String(row.created_at)),
          };
          const held = byPerson.get(member.subjectId);
          if (!held || RANK.indexOf(member.role) < RANK.indexOf(held.role)) byPerson.set(member.subjectId, member);
        }
        return { ok: true, value: [...byPerson.values()] };
      } catch (err) {
        return failure("Failed to list teamspace members", err);
      }
    },

    async set({ id, orgId, projectId, subjectId, role, at }) {
      try {
        const before = await roleOf(orgId, projectId, subjectId);
        if (before.role === role && before.rows === 1) return { ok: true, value: { kind: "unchanged" } };
        // One atomic batch. The first statement ends the old role unless that
        // would leave the teamspace without an owner; the second gives the new
        // one only when no role is left standing, so a refusal writes nothing
        // and two changes at once cannot both pass the check.
        const isMember = `EXISTS (SELECT 1 FROM membership_organization_members m
            WHERE m.org_id = $1 AND m.subject_id = $3 AND m.subject_type = 'user' AND m.status = 'active')`;
        const [, inserted] = await executeBatch(executor, [
          {
            text: `UPDATE membership_role_assignments SET revoked_at = $4
                    WHERE ${OWN} AND ${isMember}
                      AND (role <> 'project_admin' OR $5 = 'project_admin' OR ${ANOTHER_OWNER})
                    RETURNING id`,
            params: [orgId, projectId, subjectId, at.toISOString(), role],
          },
          {
            text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
                   SELECT $5, $1, $3, 'user', $6, 'project', $2, $4
                    WHERE ${isMember}
                      AND NOT EXISTS (SELECT 1 FROM membership_role_assignments WHERE ${OWN})
                   RETURNING id`,
            params: [orgId, projectId, subjectId, at.toISOString(), id, role],
          },
        ]);
        if ((inserted?.rows.length ?? 0) > 0) return { ok: true, value: { kind: "set", previousRole: before.role } };
        const member = await executor.execute(
          `SELECT 1 AS one FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2 AND subject_type = 'user' AND status = 'active'`,
          [orgId, subjectId],
        );
        return { ok: true, value: member.rows.length > 0 ? { kind: "last_owner" } : { kind: "not_a_member" } };
      } catch (err) {
        return failure("Failed to set a teamspace role", err);
      }
    },

    async remove({ orgId, projectId, subjectId, at }) {
      try {
        const { rows } = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_role_assignments SET revoked_at = $4
            WHERE ${OWN} AND (role <> 'project_admin' OR ${ANOTHER_OWNER})
            RETURNING role`,
          [orgId, projectId, subjectId, at.toISOString()],
        );
        const left = await roleOf(orgId, projectId, subjectId);
        if (left.role !== null) return { ok: true, value: { kind: "last_owner" } };
        if (rows.length === 0) return { ok: true, value: { kind: "not_found" } };
        const held = rows.map((r) => String(r.role)).sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b));
        return { ok: true, value: { kind: "removed", previousRole: held[0] as ProjectMemberRole } };
      } catch (err) {
        return failure("Failed to remove a teamspace member", err);
      }
    },
  };
}
